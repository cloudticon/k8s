import { describe, expect, expectTypeOf, it, vi } from "vitest";
import { checkInput, defineFactory, z, type ZType } from "./index";

const web = z.object({
  name: z.string(),
  replicas: z.number().optional(),
  public: z.boolean().optional(),
  port: z.intOrString().optional(),
  type: z.enum(["ClusterIP", "NodePort"]).optional(),
  env: z.record(z.string()).optional(),
  annotations: z.record(z.string()).optional(),
  volumes: z
    .array(z.object({ name: z.string(), size: z.number().optional() }))
    .optional(),
  probe: z.object({ path: z.string() }).optional(),
  routes: z.record(z.object({ host: z.string() })).optional(),
  extra: z.unknown().optional(),
});

function problem(schema: ZType<any>, value: unknown) {
  try {
    checkInput(schema, value);
  } catch (e) {
    const { message, code, path, hint } = e as Error & Record<string, unknown>;
    expect(e).toBeInstanceOf(Error);
    expect(code).toBe("invalid-input");
    return { message, path, hint };
  }
  throw new Error("checkInput accepted the value");
}

describe("checkInput: accepted values", () => {
  it("returns the same reference and adds no defaults", () => {
    const schema = z.object({ name: z.string(), replicas: z.number().default(2) });
    const value = { name: "api" };
    expect(checkInput(schema, value)).toBe(value);
    expect(value).toEqual({ name: "api" });
  });

  it("accepts every kind of field", () => {
    const value = {
      name: "api",
      replicas: 0,
      public: false,
      port: "http",
      type: "NodePort",
      env: { A: "", "a.b/c": "x" },
      volumes: [{ name: "data", size: 1 }, { name: "tmp" }],
      probe: { path: "/" },
      routes: { main: { host: "a.example" } },
      extra: null,
    };
    expect(checkInput(web, value)).toBe(value);
  });

  it("treats undefined as an absent field", () => {
    expect(() =>
      checkInput(web, { name: "api", replicas: undefined, env: { A: undefined } }),
    ).not.toThrow();
    expect(() => checkInput(web.optional(), undefined)).not.toThrow();
  });

  it("z.unknown takes anything", () => {
    for (const extra of [null, 1.5, "x", [1, null], { any: { thing: true } }]) {
      expect(() => checkInput(web, { name: "api", extra })).not.toThrow();
      expect(() => checkInput(z.unknown(), extra)).not.toThrow();
    }
  });

  it("z.intOrString takes an integer or a string", () => {
    expect(checkInput(z.intOrString(), 80)).toBe(80);
    expect(checkInput(z.intOrString(), "25%")).toBe("25%");
  });

  it("returns the inferred type", () => {
    const schema = z.object({ name: z.string(), replicas: z.number().optional() });
    expectTypeOf(checkInput(schema, { name: "api" })).toEqualTypeOf<{
      name: string;
      replicas?: number;
    }>();
  });
});

describe("checkInput: unknown fields", () => {
  it("names the key and the nearest known field", () => {
    expect(problem(web, { name: "api", replcas: 3 })).toEqual({
      message: 'unknown field "replcas"',
      path: "replcas",
      hint: 'did you mean "replicas"?',
    });
  });

  it("ignores case when it looks for the nearest field", () => {
    expect(problem(web, { name: "api", REPLICAS: 3 }).hint).toBe(
      'did you mean "replicas"?',
    );
  });

  it("lists the known fields when none is close", () => {
    const schema = z.object({ name: z.string(), port: z.number().optional() });
    expect(problem(schema, { name: "api", somethingElse: 1 })).toEqual({
      message: 'unknown field "somethingElse"',
      path: "somethingElse",
      hint: "known fields: name, port",
    });
    expect(problem(z.object({}), { a: 1 }).hint).toBe("this object takes no fields");
  });

  it("reports it in nested objects, array items and records", () => {
    expect(problem(web, { name: "api", probe: { pth: "/" } })).toEqual({
      message: 'unknown field "pth"',
      path: "probe.pth",
      hint: 'did you mean "path"?',
    });
    expect(
      problem(web, { name: "api", volumes: [{ name: "a" }, { name: "b", siz: 1 }] }).path,
    ).toBe("volumes[1].siz");
    expect(
      problem(web, { name: "api", routes: { main: { hots: "a" } } }).path,
    ).toBe("routes.main.hots");
  });

  it("comes before a missing field", () => {
    expect(problem(web, { nmae: "api" })).toEqual({
      message: 'unknown field "nmae"',
      path: "nmae",
      hint: 'did you mean "name"?',
    });
  });

  it("does not take Object.prototype members for known fields", () => {
    for (const key of ["constructor", "toString", "hasOwnProperty"]) {
      expect(problem(web, { name: "api", [key]: "x" }).message).toBe(
        `unknown field "${key}"`,
      );
    }
    expect(problem(z.object({ constructor: z.string() }), {}).message).toBe(
      'missing required field "constructor"',
    );
  });

  it("reports an unknown key even when its value is undefined", () => {
    expect(problem(web, { name: "api", replcas: undefined }).path).toBe("replcas");
  });
});

describe("checkInput: missing fields", () => {
  it("names the field, for an absent key and for undefined", () => {
    const missing = {
      message: 'missing required field "name"',
      path: "name",
      hint: 'set "name" to a string',
    };
    expect(problem(web, {})).toEqual(missing);
    expect(problem(web, { name: undefined })).toEqual(missing);
  });

  it("reports the first missing field in schema order", () => {
    const schema = z.object({ b: z.string(), a: z.string() });
    expect(problem(schema, {}).path).toBe("b");
  });

  it("requires a z.unknown field that is not optional", () => {
    const schema = z.object({ data: z.unknown() });
    expect(problem(schema, {})).toEqual({
      message: 'missing required field "data"',
      path: "data",
      hint: 'set "data" to any value',
    });
    expect(() => checkInput(schema, { data: null })).not.toThrow();
  });
});

describe("checkInput: wrong types", () => {
  it.each([
    [z.string(), 5, "expected a string, got a number"],
    [z.string(), ["a"], "expected a string, got an array"],
    [z.number(), "3", "expected an integer, got a string"],
    [z.number(), 1.5, "expected an integer, got number 1.5"],
    [z.number(), NaN, "expected an integer, got number NaN"],
    [z.number(), Infinity, "expected an integer, got number Infinity"],
    [z.boolean(), "true", "expected a boolean, got a string"],
    [z.intOrString(), true, "expected an integer or a string, got a boolean"],
    [z.intOrString(), 1.5, "expected an integer or a string, got number 1.5"],
    [z.array(z.string()), { a: 1 }, "expected an array, got an object"],
    [z.record(z.string()), ["a"], "expected an object, got an array"],
    [z.object({}), "x", "expected an object, got a string"],
    [z.object({}), () => 1, "expected an object, got a function"],
    [z.object({}), null, "expected an object, got null"],
    [z.object({}), undefined, "expected an object, got undefined"],
    [z.enum(["a", "b"]), 1, 'expected one of "a", "b", got a number'],
  ] as [ZType<any>, unknown, string][])("%# %s", (schema, value, message) => {
    const got = problem(z.object({ f: z.array(schema) }), { f: [value] });
    expect(got.message).toBe(message);
    expect(got.path).toBe("f[0]");
    expect(got.hint).toBeTruthy();
  });

  it("does not print a value of the wrong type", () => {
    const { message, hint } = problem(web, { name: "api", replicas: "s3cret" });
    expect(`${message} ${hint}`).not.toContain("s3cret");
  });

  it("says how to pass an optional field that is null", () => {
    expect(problem(web, { name: "api", replicas: null })).toEqual({
      message: "expected an integer, got null",
      path: "replicas",
      hint: "the field is optional: leave it out, or write `?? undefined` after a value that can be null",
    });
    expect(problem(web, { name: null }).hint).toBe("pass a string");
  });

  it("reports the root value with an empty path", () => {
    expect(problem(web, "api").path).toBe("");
  });
});

describe("checkInput: enums", () => {
  it("lists the values and suggests the nearest one", () => {
    expect(problem(web, { name: "api", type: "NodePrt" })).toEqual({
      message: 'expected one of "ClusterIP", "NodePort", got "NodePrt"',
      path: "type",
      hint: 'did you mean "NodePort"?',
    });
    expect(problem(web, { name: "api", type: "Something" }).hint).toBe(
      'use one of "ClusterIP", "NodePort"',
    );
  });
});

describe("checkInput: paths", () => {
  it("writes nested paths as a.b[0].c", () => {
    const schema = z.object({
      a: z.object({ b: z.array(z.object({ c: z.enum(["x"]) })) }),
    });
    const path = "a.b[0].c";
    expect(problem(schema, { a: { b: [{}] } })).toMatchObject({
      message: 'missing required field "c"',
      path,
    });
    expect(problem(schema, { a: { b: [{ c: 1 }] } }).path).toBe(path);
    expect(problem(schema, { a: { b: [{ c: "other" }] } }).path).toBe(path);
  });

  it("quotes keys that are not identifiers", () => {
    expect(
      problem(web, { name: "api", annotations: { "a.b/c": 1 } }).path,
    ).toBe('annotations["a.b/c"]');
    expect(problem(web, { name: "api", "x-y": 1 }).path).toBe('["x-y"]');
  });
});

describe("defineFactory", () => {
  const schema = z.object({ name: z.string(), replicas: z.number().optional() });

  it("passes checked input to the function and returns its result", () => {
    const factory = defineFactory(schema, (input) => ({ got: input }));
    const input = { name: "api" };
    expect(factory(input).got).toBe(input);
  });

  it("does not call the function when the input is wrong", () => {
    const build = vi.fn();
    const factory = defineFactory(schema, build);
    expect(() => factory({ name: "api", replcas: 3 } as any)).toThrow(
      'unknown field "replcas"',
    );
    expect(build).not.toHaveBeenCalled();
  });

  it("exposes the schema as plain data", () => {
    const factory = defineFactory(schema, () => undefined);
    expect(factory._isCtFactory).toBe(true);
    expect(factory.inputSchema).toBe(schema._def);
    expect(JSON.parse(JSON.stringify(factory.inputSchema))).toEqual({
      type: "object",
      properties: {
        name: { type: "string" },
        replicas: { type: "integer", optional: true },
      },
      required: ["name"],
    });
  });

  it("types the argument and the result", () => {
    const factory = defineFactory(schema, (input) => input.name);
    expectTypeOf(factory).parameter(0).toEqualTypeOf<{
      name: string;
      replicas?: number;
    }>();
    expectTypeOf(factory).returns.toEqualTypeOf<string>();
  });
});
