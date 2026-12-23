export interface TypeDef {
  type: string;
  optional?: boolean;
  default?: unknown;
  description?: string;
  enum?: string[];
  items?: TypeDef;
  additionalProperties?: TypeDef;
  properties?: Record<string, TypeDef>;
  required?: string[];
  intOrString?: boolean;
  preserveUnknown?: boolean;
}

export interface ZType<T = unknown> {
  readonly _def: TypeDef;
  readonly _output: T;
  optional(): ZType<T | undefined>;
  default(v: unknown): ZType<T | undefined>;
  describe(d: string): ZType<T>;
}

function createType<T = unknown>(def: TypeDef): ZType<T> {
  return {
    _def: def,
    optional: () => createType<T | undefined>({ ...def, optional: true }),
    default: (v: unknown) =>
      createType<T | undefined>({ ...def, default: v, optional: true }),
    describe: (d: string) => createType<T>({ ...def, description: d }),
  } as ZType<T>;
}

type Simplify<T> = { [K in keyof T]: T[K] } & {};

type RequiredKeys<T extends Record<string, ZType<any>>> = {
  [K in keyof T]: undefined extends T[K]["_output"] ? never : K;
}[keyof T];

type OptionalKeys<T extends Record<string, ZType<any>>> = {
  [K in keyof T]: undefined extends T[K]["_output"] ? K : never;
}[keyof T];

export type Infer<T extends ZType<any>> = T["_output"];

export type InferShape<T extends Record<string, ZType<any>>> = Simplify<
  { [K in RequiredKeys<T>]: Infer<T[K]> } & {
    [K in OptionalKeys<T>]?: Exclude<Infer<T[K]>, undefined>;
  }
>;

export const z = {
  string: (): ZType<string> => createType<string>({ type: "string" }),
  number: (): ZType<number> => createType<number>({ type: "integer" }),
  boolean: (): ZType<boolean> => createType<boolean>({ type: "boolean" }),
  intOrString: (): ZType<number | string> =>
    createType<number | string>({ type: "string", intOrString: true }),
  unknown: (): ZType<unknown> =>
    createType<unknown>({ type: "object", preserveUnknown: true }),
  enum: <const T extends readonly string[]>(values: T): ZType<T[number]> =>
    createType<T[number]>({ type: "string", enum: [...values] }),
  array: <T>(itemType: ZType<T>): ZType<T[]> =>
    createType<T[]>({ type: "array", items: itemType._def }),
  record: <T>(valueType: ZType<T>): ZType<Record<string, T>> =>
    createType<Record<string, T>>({
      type: "object",
      additionalProperties: valueType._def,
    }),
  object: <T extends Record<string, ZType<any>>>(
    shape: T,
  ): ZType<InferShape<T>> => {
    const properties: Record<string, TypeDef> = {};
    const required: string[] = [];
    for (const [key, val] of Object.entries(shape)) {
      properties[key] = val._def;
      if (!val._def.optional) required.push(key);
    }
    return createType<InferShape<T>>({ type: "object", properties, required });
  },
};

/** A function whose argument is checked against a schema (`defineFactory`). */
export interface Factory<TInput = unknown, TResult = unknown> {
  (input: TInput): TResult;
  /** The input schema as plain data, for tools such as `ct explain`. */
  inputSchema: TypeDef;
  _isCtFactory: true;
}

/**
 * Checks `value` against `schema` and returns the same value: no copy, no
 * defaults filled in. The first problem is thrown as an error with `code`,
 * `path` and `hint`, which ct reports at the call in the project's code.
 */
export function checkInput<T extends ZType<any>>(
  schema: T,
  value: unknown,
): Infer<T> {
  if (value !== undefined || !schema._def.optional)
    checkValue(schema._def, value, "");
  return value as Infer<T>;
}

/** Declares a function that checks its argument with `checkInput` first. */
export function defineFactory<T extends ZType<any>, TResult>(
  schema: T,
  fn: (input: Infer<T>) => TResult,
): Factory<Infer<T>, TResult> {
  return Object.assign(
    (input: Infer<T>): TResult => fn(checkInput(schema, input)),
    { inputSchema: schema._def, _isCtFactory: true as const },
  );
}

function checkValue(def: TypeDef, value: unknown, path: string): void {
  if (def.preserveUnknown) return;
  if (!hasType(def, value)) throw wrongType(def, value, path);
  if (def.enum && !def.enum.includes(value as string)) {
    const closest = closestName(value as string, def.enum);
    throw invalidInput(
      `expected ${typeName(def)}, got ${JSON.stringify(value)}`,
      path,
      closest === undefined
        ? `use ${typeName(def)}`
        : `did you mean ${JSON.stringify(closest)}?`,
    );
  }
  if (def.items) {
    for (const [i, item] of (value as unknown[]).entries()) {
      if (item !== undefined || !def.items.optional)
        checkValue(def.items, item, `${path}[${i}]`);
    }
  } else if (def.properties) {
    checkFields(def, value as Record<string, unknown>, path);
  } else if (def.additionalProperties) {
    for (const [key, item] of Object.entries(value as object)) {
      if (item !== undefined)
        checkValue(def.additionalProperties, item, childPath(path, key));
    }
  }
}

function checkFields(
  def: TypeDef,
  value: Record<string, unknown>,
  path: string,
): void {
  const properties = def.properties ?? {};
  const known = Object.keys(properties);
  // Unknown keys go first: for a misspelled required field, "did you mean"
  // helps more than "missing".
  for (const key of Object.keys(value)) {
    if (hasOwn(properties, key)) continue;
    const closest = closestName(key, known);
    let hint = "this object takes no fields";
    if (closest !== undefined) hint = `did you mean ${JSON.stringify(closest)}?`;
    else if (known.length > 0) hint = `known fields: ${known.join(", ")}`;
    throw invalidInput(
      `unknown field ${JSON.stringify(key)}`,
      childPath(path, key),
      hint,
    );
  }
  for (const key of known) {
    const field = properties[key];
    // Own keys only: `Values` throws when a key it does not have is read.
    const item = hasOwn(value, key) ? value[key] : undefined;
    if (item !== undefined) {
      checkValue(field, item, childPath(path, key));
    } else if (!field.optional) {
      throw invalidInput(
        `missing required field ${JSON.stringify(key)}`,
        childPath(path, key),
        `set ${JSON.stringify(key)} to ${typeName(field)}`,
      );
    }
  }
}

function hasType(def: TypeDef, value: unknown): boolean {
  if (def.intOrString)
    return typeof value === "string" || Number.isInteger(value);
  switch (def.type) {
    case "integer":
      return Number.isInteger(value);
    case "array":
      return Array.isArray(value);
    case "object":
      return (
        typeof value === "object" && value !== null && !Array.isArray(value)
      );
    default:
      return typeof value === def.type;
  }
}

function typeName(def: TypeDef): string {
  if (def.preserveUnknown) return "any value";
  if (def.enum)
    return `one of ${def.enum.map((v) => JSON.stringify(v)).join(", ")}`;
  if (def.intOrString) return "an integer or a string";
  return withArticle(def.type);
}

// The value itself stays out of the message, it can be a secret; a number
// that is not an integer is the exception.
function wrongType(def: TypeDef, value: unknown, path: string): Error {
  let got = withArticle(typeof value);
  if (value === null || value === undefined) got = String(value);
  else if (Array.isArray(value)) got = "an array";
  else if (
    typeof value === "number" &&
    (def.type === "integer" || def.intOrString)
  )
    got = `number ${value}`;
  return invalidInput(
    `expected ${typeName(def)}, got ${got}`,
    path,
    value === null && def.optional
      ? "the field is optional: leave it out, or write `?? undefined` after a value that can be null"
      : `pass ${typeName(def)}`,
  );
}

function withArticle(type: string): string {
  return `${/^[aeiou]/.test(type) ? "an" : "a"} ${type}`;
}

// ct turns an error with these fields into a diagnostic.
function invalidInput(message: string, path: string, hint: string): Error {
  return Object.assign(new Error(message), {
    code: "invalid-input",
    path,
    hint,
  });
}

function hasOwn(obj: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

function childPath(path: string, key: string): string {
  if (!/^[A-Za-z_$][\w$]*$/.test(key)) return `${path}[${JSON.stringify(key)}]`;
  return path === "" ? key : `${path}.${key}`;
}

/** The candidate nearest to `name`, if it is close enough to be a typo. */
function closestName(name: string, candidates: string[]): string | undefined {
  let best: string | undefined;
  let bestDistance = Math.max(Math.floor(name.length / 3), 2) + 1;
  for (const candidate of candidates) {
    const distance = levenshtein(name.toLowerCase(), candidate.toLowerCase());
    if (distance < bestDistance) {
      best = candidate;
      bestDistance = distance;
    }
  }
  return best;
}

function levenshtein(a: string, b: string): number {
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
    }
    prev = cur;
  }
  return prev[b.length];
}
