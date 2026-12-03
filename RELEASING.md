# Releasing

Releases are published by a maintainer from a clean checkout of `main`.

1. Verify CI is green and run `pnpm run ci` locally (`build`, `test`, `check:pack`).
2. Set the same version string in all six places (checked by `packages/server/test/version.test.ts`):
   - `packages/protocol/package.json`
   - `packages/client/package.json`
   - `packages/server/package.json`
   - `packages/web/package.json`
   - `SDK_VERSION` in `packages/client/src/index.ts`
   - `SERVER_VERSION` in `packages/server/src/server.ts`
3. Update `CHANGELOG.md` to replace `(unreleased)` with the release date, then re-run `pnpm run ci`.
4. Authenticate with npm (`npm login`). For the first release, ensure the `@rn-debug-kit` npm scope exists and your account has publish access.
5. Publish packages in dependency order (`pnpm publish` rewrites `workspace:*` to concrete versions):

   ```bash
   pnpm --filter @rn-debug-kit/protocol publish --access public
   pnpm --filter @rn-debug-kit/client publish --access public
   pnpm --filter rn-debug-kit publish
   ```

6. Commit the version bump if not already committed, then tag and push the tag:

   ```bash
   git tag v<version>
   git push origin v<version>
   ```

7. Smoke-test in a fresh React Native app by installing `@rn-debug-kit/client` and `rn-debug-kit` from npm and following the quick start in `README.md`.
