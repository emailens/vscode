import { createRequire } from "node:module";
import { build, context } from "esbuild";

const watch = process.argv.includes("--watch");
const minify = process.argv.includes("--minify");

/**
 * Some dependencies ship an ESM build that calls `createRequire(import.meta.url)`
 * to load its own data files. Bundled into CommonJS, `import.meta.url` is
 * undefined and the module throws on load — which takes the whole extension
 * with it, before `activate()` is ever called.
 *
 * esbuild picks a package's `import` or `require` entry from the *importing*
 * file's module type, and the engine is ESM, so its dependencies resolve to
 * their ESM builds. `require.resolve` here picks the `require` entry instead,
 * which for these packages is a plain CommonJS build with no such trick in it.
 *
 * Found by an integration test: the extension loaded fine in unit tests, which
 * import the sources directly, and failed to load at all in a real editor.
 */
const PREFER_COMMONJS = ["css-tree"];

const preferCommonJs = {
  name: "prefer-commonjs",
  setup(build) {
    for (const name of PREFER_COMMONJS) {
      build.onResolve({ filter: new RegExp(`^${name}$`) }, (args) => {
        // Resolve from whoever imported it: these are the engine's
        // dependencies, and in a linked checkout they live beside the engine
        // rather than beside this extension.
        const from = createRequire(args.importer);
        return { path: from.resolve(name) };
      });
    }
  },
};

const options = {
  entryPoints: ["src/extension.ts"],
  outfile: "out/extension.js",
  bundle: true,
  format: "cjs",
  platform: "node",
  target: "node20",
  external: ["vscode"],
  plugins: [preferCommonJs],
  sourcemap: watch,
  minify,
  logLevel: "info",
};

if (watch) {
  const ctx = await context(options);
  await ctx.watch();
} else {
  await build(options);
}
