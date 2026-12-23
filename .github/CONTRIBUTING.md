# Contributing to ffluent

Thank you for helping! You don't have to ask before you fix a bug or improve the docs. For a new feature or a change to
the API, please open an issue first, so that nobody does work we can't merge.

## Reporting a bug

Please include:

- your versions of ffluent, ffmpeg (`ffmpeg -version`), Node.js and your operating system
- a small piece of code that shows the problem
- the whole error message, and `err.stderr`
- the input file or a link to it, if the problem only happens with some files

Try the same command without ffluent first. This prints it:

```js
ffmpeg('in.mp4')
  .on('start', (commandLine) => console.log(commandLine))
  .save('out.mp4');
```

If ffmpeg gives the same error in a terminal, the problem is in the command or in ffmpeg. The
[ffmpeg documentation](https://ffmpeg.org/documentation.html) can help then. In a terminal, names with spaces need
quotes. In ffluent they must not have them.

## Setting up

You need Node.js, and ffmpeg and ffprobe in your `PATH`. In a copy of this repository:

```sh
npm install
npm test
```

`npm test` builds the project, checks the types, runs all tests and shows the coverage. If you don't have flvtool2,
which is likely, set `FLVTOOL2_PRESENT` to `no` first, or its tests fail:

```sh
FLVTOOL2_PRESENT=no npm test                # Mac, Linux, Git Bash
$env:FLVTOOL2_PRESENT = "no"; npm test      # PowerShell
```

To run one test file, build first:

```sh
npm run build
npx mocha --require should test/promises.test.js
```

Some tests are skipped, depending on your system. That is normal.

## Where things are

| Path | What it is |
|---|---|
| `src/fluent-ffmpeg.ts` | The command itself, puts the other parts together |
| `src/options/` | The methods that set options, such as `size()` and `audioCodec()` |
| `src/processor.ts` | Builds the command line and runs ffmpeg: `run()`, `kill()`, events, promises |
| `src/recipes.ts` | `save()`, `pipe()`, `screenshots()`, `mergeToFile()` |
| `src/ffprobe.ts` | Reads information about files |
| `src/capabilities.ts` | Finds ffmpeg, and asks it for its filters, formats and codecs |
| `src/capability-parsers.ts` | Reads the filter and format lists that ffmpeg prints |
| `index.d.ts` | The public types, written by hand |
| `lib/` | The built JavaScript. Don't edit it, it is not in git |
| `test/` | The tests. `test/types/usage.ts` checks the types |

## Changing the code

- **Existing code must keep working.** People switch to ffluent without changing theirs, so don't remove or rename
  anything, or change what a method returns.
- **Add a test** that fails without your change. Tests use a real ffmpeg where possible.
- **Don't add dependencies.** ffluent has none, and that is a promise to its users.
- **Changed a public method?** Update `index.d.ts`, `test/types/usage.ts` and [the reference](../doc/reference.md). If it
  now differs from fluent-ffmpeg, also update [the switching guide](../doc/switching.md).
- Keep a pull request to one subject, and say in it which ffmpeg version and system you tested with.

## When a new ffmpeg version breaks something

This is the most useful thing to report or fix. ffluent reads text that ffmpeg prints for people, and that text changes
sometimes. Compare the output of these commands with what the parsers expect:

```sh
ffmpeg -hide_banner -filters
ffmpeg -hide_banner -formats
ffmpeg -hide_banner -codecs
ffmpeg -hide_banner -encoders
```

For filters and formats, add a few of the new lines to `test/capability-parsers.test.js` and make them pass. Keep the
samples of older versions, because people still use those.
