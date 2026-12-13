import pkg from "../package.json";

/**
 * Application version shown in the UI.
 *
 * Source of truth is `web/package.json`, which `scripts/sync_versions.py`
 * keeps equal to `pyproject.toml` and the other manifests. Importing the
 * manifest instead of hardcoding the string means a release bump (or the
 * `validate-version` harness sensor) can never leave the UI stale.
 */
export const APP_VERSION: string = pkg.version;
