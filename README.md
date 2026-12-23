# cloudticon/k8s

Typed Kubernetes resource factories for [`ct`](https://github.com/cloudticon/ct), the CLI that renders packages written in TypeScript (`main.ct`). The library runs inside `ct`: no Node and no npm packages at runtime.

There is one factory per kind. The Kubernetes kinds come from `core/v1`, `apps/v1`, `batch/v1`, `autoscaling/v2`, `networking.k8s.io/v1`, `policy/v1`, `rbac.authorization.k8s.io/v1` and `storage.k8s.io/v1`. The [version tags](#versions) have all of these; `master` has most of them, and cert-manager, Istio and Cloudticon resources. Define any other kind with [`resource`](#custom-resources-resource).

A call registers the object for rendering and returns it:

```ts
// main.ct
import { configMap, service } from "github.com/cloudticon/k8s@v1.38.2";

configMap({ name: "web", data: { LOG_LEVEL: "info" } });

service({
  name: "web",
  selector: { app: "web" },
  ports: [{ port: 80 }],
});
```

`name`, `namespace`, `labels` and `annotations` go to `metadata`; the other fields are the fields of the kind.

## Versions

Import a tag to pin the version of the library:

```ts
import { deployment } from "github.com/cloudticon/k8s@v1.38.2";
```

Versions are `v1.<minor>.<patch>`: `<minor>` is the Kubernetes minor version and `<patch>` counts the releases of the library for it. The third number is not the Kubernetes patch version.

| Branch | Generated from Kubernetes | Tag |
|--------|---------------------------|-----|
| `release-1.38` | v1.38.0 | `v1.38.2` |
| `release-1.37` | v1.37.4 | `v1.37.2` |
| `release-1.36` | v1.36.8 | `v1.36.2` |

The tags have only the Kubernetes kinds listed above. `master` is not versioned: it changes without a new version. It has cert-manager, Istio and Cloudticon resources, but lacks some Kubernetes kinds of the tags, such as `csiDriver` and `controllerRevision`.

## Custom resources: `resource`

`resource(apiVersion, kind, opts)` defines a factory for any kind. Describe the fields with `z`:

```ts
import { resource, z } from "github.com/cloudticon/k8s@v1.38.2";

const redis = resource("redis.redis.opstreelabs.in/v1beta2", "Redis", {
  spec: { kubernetesConfig: z.object({ image: z.string() }) },
});

redis({ name: "cache", kubernetesConfig: { image: "redis:7.2" } });
```

Use `topLevel` for fields that sit next to `metadata` instead of under `spec`, and `scope: "Cluster"` for kinds without a namespace.

## Schemas: `z`

| Schema | Accepts |
|--------|---------|
| `z.string()` | a string |
| `z.number()` | an integer (`1.5` is an error) |
| `z.boolean()` | `true` or `false` |
| `z.intOrString()` | an integer or a string, e.g. a port or `"25%"` |
| `z.enum(["a", "b"])` | one of the listed strings |
| `z.array(item)` | an array of `item` |
| `z.record(value)` | an object with any keys and `value` as every value |
| `z.object({ ... })` | an object with exactly these fields |
| `z.unknown()` | anything |

Every schema has `.optional()`, `.default(value)` (also makes the field optional; the value is only recorded in the schema) and `.describe(text)`. `Infer<typeof schema>` is the TypeScript type.

## Checking input: `defineFactory` and `checkInput`

`z` in `resource()` gives types and a schema for `ct`. To check the options of your own function when it is called, declare it with `defineFactory(schema, fn)`:

```ts
// index.ts of the package github.com/acme/infra
import { defineFactory, deployment, z } from "github.com/cloudticon/k8s@v1.38.2";

export const webApp = defineFactory(
  z.object({
    name: z.string(),
    image: z.string(),
    replicas: z.number().optional(),
  }),
  ({ name, image, replicas }) =>
    deployment({
      name,
      replicas: replicas ?? 1,
      selector: { matchLabels: { app: name } },
      template: {
        metadata: { labels: { app: name } },
        spec: { containers: [{ name, image }] },
      },
    }),
);
```

A typo in a project that uses the package:

```ts
// main.ct
import { webApp } from "github.com/acme/infra@v1";

webApp({
  name: "web",
  image: "nginx:1.29",
  replcas: 3,
});
```

stops `ct template` at the call in `main.ct`:

```
Error: main.ct:4:7: replcas: unknown field "replcas" [invalid-input]
    at invalidInput (github.com/cloudticon/k8s@v1.38.2/schema.ts:230:23)
    at checkFields (github.com/cloudticon/k8s@v1.38.2/schema.ts:157:10)
    at checkValue (github.com/cloudticon/k8s@v1.38.2/schema.ts:133:16)
    at checkInput (github.com/cloudticon/k8s@v1.38.2/schema.ts:99:15)
    at github.com/cloudticon/k8s@v1.38.2/schema.ts:109:48
    at main.ct:4:7
  hint: did you mean "replicas"?
```

`checkInput(schema, value)` is the same check without the wrapper. It returns `value` itself: nothing is copied and no defaults are filled in.

What is checked:

- The first problem is thrown as an `Error` with `code: "invalid-input"`, `path` (`volumes[0].size`, `annotations["a.b/c"]`) and `hint`. Unknown fields of an object are reported before its missing and invalid ones.
- `undefined` means that the field is absent. `null` is a value: for an optional key of `Values` that can be `null`, write `replicas: Values.replicas ?? undefined`.
- Messages do not print a value of the wrong type, since it can be a secret. A number that is not an integer and a string outside an enum are printed.

A function made with `defineFactory` carries its schema as plain data in `inputSchema`, and the marker `_isCtFactory: true`, so that tools can list its options.

## Development

```bash
npm ci
npm test
npx tsc --noEmit -p .
```
