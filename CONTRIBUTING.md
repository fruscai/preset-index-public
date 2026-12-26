# Contributing to Preset Index

Check the scanner and worker before starting Electron. Use a small disposable preset folder with two files of the same name in separate subfolders. Report which rows appear and whether each opens the correct location. These syntax checks do not launch the app.

From the repository root, run the following check in a POSIX shell.

```sh
node --check src/scanner.js && node --check src/scan-worker.js && node --check src/main.js
```

## What to include in a change

Test a same-size pair with different contents as well as an exact copy. Report group and copy counts separately. Keep commercial preset files out of fixtures.

Include the revision you tested and the first failing step. See [setup and troubleshooting](README.md) and [security guidance](SECURITY.md).
