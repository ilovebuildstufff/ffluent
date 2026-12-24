# Switching from fluent-ffmpeg

Compared with fluent-ffmpeg 2.1.3, the last version.

## In your own project

**Without changing code.** Keep the old name, but let npm install ffluent under it. In `package.json`:

```json
"dependencies": {
  "fluent-ffmpeg": "npm:ffluent@^2.3.0"
}
```

Then run `npm install`. `require('fluent-ffmpeg')` and `import ffmpeg from 'fluent-ffmpeg'` now load ffluent.

**With the new name.** Run `npm uninstall fluent-ffmpeg` and `npm install ffluent`, then change the name in your imports.

**Types.** Remove `@types/fluent-ffmpeg`, the types are included. They are based on that package, so types such as
`ffmpeg.FfmpegCommand` and `ffmpeg.FfprobeData` keep their names.

## When another package uses fluent-ffmpeg

npm can replace it everywhere in your project. Add this to `package.json`, next to `dependencies`:

```json
"overrides": {
  "fluent-ffmpeg": "npm:ffluent@^2.3.0"
}
```

Delete `node_modules` and `package-lock.json` once and run `npm install`, because npm does not always apply a new
override to packages that are already installed. That also updates your other packages within the ranges you allow.

## What is different

Most projects will not notice these.

| | fluent-ffmpeg 2.1.3 | ffluent |
|---|---|---|
| Error messages | Often only `Conversion failed!` | Also has up to 10 lines with the reason, so **don't compare the whole message** |
| `run()` with an object, such as `run({})` | The object was ignored | Returns a promise instead of the command. `run()` without one is unchanged |
| `getAvailableFilters()` | Empty with ffmpeg 8 and newer | Complete. `input` and `output` can also be `'dynamic'` (the number of streams varies) or `'mixed'` (audio and video) |
| `getAvailableFormats()` | Misses devices such as `lavfi` with ffmpeg 7 and newer | Complete, with devices |
| ffmpeg can't be started, for example because `cwd` does not exist | The program crashed | The `error` event |
| `flvmeta()` without flvmeta or flvtool2 installed | The program crashed after converting | The `error` event, before converting |
| `clone()` of a command with an input stream | The clone treated the stream as a file | Works. Two commands still can't both read the whole stream |
| The `podcast` preset | Fails with current ffmpeg versions | Works |
| The `-vsync` option, which ffmpeg 9.1 no longer has | `Unrecognized option 'vsync'` | Replaced with `-fps_mode`, only when ffmpeg doesn't know `-vsync` |
| A `Buffer` as input | An error | Works |
| MP4 from a stream when the index is at the end of the file | An error | Works, through a temporary file |
| MP4 to a stream | An error without the right `-movflags` | Works, the options are added |
| `screenshots()` of a stream with `count` or a percentage | An error | Works, through a temporary file |
| `progress.percent` when only a part of the input is used, for example with `duration()` | Percentage of the whole input, so it ended too low | Percentage of that part |
| Stopping ffmpeg on Windows when Chocolatey or Scoop installed it | Can leave ffmpeg running | Stops it |
| Bundled into an ES module, for example with Rollup | `__dirname is not defined` | Works. esbuild also needs a [`require` banner](https://github.com/evanw/esbuild/issues/1921) for any CommonJS package that uses Node.js modules |

Files inside the package are not part of the API. If you load one directly, such as `fluent-ffmpeg/lib/utils`, check that
it still does what you need.

## Optional: use promises

You don't have to change this, but a wrapper like this one:

```js
await new Promise((resolve, reject) => {
  ffmpeg('in.mp4').on('end', resolve).on('error', reject).save('out.mp4');
});
```

can become:

```js
await ffmpeg('in.mp4').run({ to: 'out.mp4' });
```

This also waits until ffmpeg has really stopped, so you can delete the files right away. See the
[reference](reference.md#run-start-processing) for cancelling.

## Going back

Put the old line back in `package.json` and run `npm install`. Only code that uses the new promises needs changing.
