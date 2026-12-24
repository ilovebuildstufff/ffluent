# ffluent

A drop-in replacement for [`fluent-ffmpeg`](https://github.com/fluent-ffmpeg/node-fluent-ffmpeg), which is no longer
maintained. The commands are the same, and it works with current ffmpeg versions.

```js
import ffmpeg from 'ffluent';

await ffmpeg('in.mp4').size('640x?').run({ to: 'out.mp4' });
```

- **Same API.** All methods and aliases of fluent-ffmpeg 2.1.3 are there, and its own tests pass.
- **Works with current ffmpeg.** With ffmpeg 9.1, fluent-ffmpeg 2.1.3 recognises none of the 585 filters and rejects
  inputs such as `lavfi`. ffluent recognises them all. It also replaces the `-vsync` option, which ffmpeg 9.1 no longer has.
- **Promises and cancelling.** Wait for a command with `await`, stop it with an `AbortSignal`.
- **Works with memory and streams.** Use a Buffer as input or output, and MP4 files from and to streams.
- **Errors that say what went wrong**, not only `Conversion failed!`.
- **Types included**, for both `import` and `require`.
- **No dependencies.**

## Switching from fluent-ffmpeg

Change one line in your `package.json`, and leave your code as it is:

```json
"fluent-ffmpeg": "npm:ffluent@^2.3.0"
```

The [switching guide](doc/switching.md) covers types, packages that use fluent-ffmpeg themselves, and the few
differences.

## Installing

```sh
npm install ffluent
```

You need Node.js 18 or newer, and [ffmpeg](https://ffmpeg.org/download.html) with ffprobe, which most ffmpeg downloads
include. ffluent looks for both in your `PATH`. If they are somewhere else, set the `FFMPEG_PATH` and `FFPROBE_PATH`
environment variables, or:

```js
ffmpeg.setFfmpegPath('/path/to/ffmpeg');
ffmpeg.setFfprobePath('/path/to/ffprobe');
```

The tests run on Linux with ffmpeg 4.4, 6.1 and the development version, and on Windows with a current ffmpeg, with
Node.js 18 to 26. Mac is not fully tested yet, so please [report](.github/CONTRIBUTING.md#reporting-a-bug) anything that
doesn't work.

## Running a command

### With a promise

`run()` returns a promise when you give it an object:

```js
await ffmpeg('in.mp4')
  .videoCodec('libx264')
  .size('640x?')
  .run({ to: 'out.mp4' });
```

`to` is a file name or a writable stream. When the promise settles, ffmpeg has stopped and the output is completely
written. For several outputs, add them with `.output()` and call `.run({})`.

### With events

This works exactly as in fluent-ffmpeg:

```js
ffmpeg('in.mp4')
  .size('640x?')
  .on('progress', (progress) => console.log(progress.percent))
  .on('error', (err) => console.error(err.message))
  .on('end', () => console.log('done'))
  .save('out.mp4');
```

You can also combine them: `run({ to })` still emits `progress` and the other events.

### With data in memory

An input can be a `Buffer`, and `toBuffer()` gives you the output as one:

```js
const data = await ffmpeg(upload).size('640x?').format('mp4').toBuffer();
```

ffluent uses temporary files for this, and removes them when ffmpeg has stopped.

### Cancelling

```js
const controller = new AbortController();
setTimeout(() => controller.abort(), 100);

try {
  await ffmpeg('in.mp4').run({ to: 'out.mp4', signal: controller.signal });
} catch (err) {
  if (err.name !== 'AbortError') throw err;
  console.log('cancelled');
}
```

Use `AbortSignal.timeout(60_000)` as the signal to set a time limit. The partly written file is left behind, so delete
it if you don't need it.

### Errors

```js
try {
  await ffmpeg('missing.mp4').run({ to: 'out.mp4' });
} catch (err) {
  console.log(err.message);  // includes "No such file or directory"
  console.log(err.exitCode); // ffmpeg's exit code
  console.log(err.stderr);   // the last lines that ffmpeg printed
}
```

With events, always add an `error` listener: without one, Node.js ends your program when a command fails.

## Examples

### Make a sticker for a chat app

```js
await ffmpeg('in.mp4')
  .duration(5)
  .noAudio()
  .fps(15)
  .videoFilters('scale=512:512:force_original_aspect_ratio=decrease')
  .videoCodec('libwebp')
  .outputOptions('-loop 0')
  .run({ to: 'sticker.webp' });
```

### Make a voice note

```js
await ffmpeg('in.mp4')
  .noVideo()
  .audioCodec('libopus')
  .audioBitrate(32)
  .audioChannels(1)
  .run({ to: 'voice.ogg' });
```

### Turn any sound into raw audio for speech recognition

```js
const audio = ffmpeg('in.mp4')
  .noVideo()
  .audioFrequency(16000)
  .audioChannels(1)
  .format('s16le')
  .on('error', (err) => console.error(err.message))
  .pipe();

for await (const chunk of audio) {
  console.log(chunk.length);
}
```

### Turn images into a video

```js
await ffmpeg('frame%03d.jpg')
  .inputFPS(25)
  .videoCodec('libx264')
  .outputOptions('-pix_fmt yuv420p')
  .run({ to: 'frames.mp4' });
```

Images can also come from a stream, for example screenshots of a browser. Add `.inputFormat('image2pipe')` for that.

### Take screenshots of a video

```js
import { once } from 'node:events';

const command = ffmpeg('in.mp4').screenshots({ count: 4, folder: 'screenshots', size: '320x?' });
await once(command, 'end');
```

### Read information about a file

```js
import { promisify } from 'node:util';

const { format, streams } = await promisify(ffmpeg.ffprobe)('in.mp4');
console.log(format.duration, streams[0].codec_name);
```

The [reference](doc/reference.md) describes every method.

## What it does not do

ffluent does not include ffmpeg and does not run in the browser. It builds a command line, starts ffmpeg and reports
back. If ffmpeg can't do something, ffluent can't either.

## Contributing

Bug reports and pull requests are welcome. The [contributor guide](.github/CONTRIBUTING.md) explains how to set up the
project and run the tests.

## Credits and license

ffluent continues the work of Stefan Schaermeli and
[the fluent-ffmpeg contributors](https://github.com/fluent-ffmpeg/node-fluent-ffmpeg/graphs/contributors), with their
full history. The types are based on `@types/fluent-ffmpeg` from DefinitelyTyped. [MIT license](LICENSE).
