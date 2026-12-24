// Checked by the TypeScript compiler only, never run
import ffmpeg = require('../..');
import { PassThrough } from 'stream';

const command: ffmpeg.FfmpegCommand = ffmpeg('in.mp4', { timeout: 60, cwd: '/tmp' });

command
  .size('1080x1920')
  .autopad('white')
  .audioFilters({ filter: 'volume', options: '0.5' })
  .videoFilters('hflip', { filter: 'vflip' })
  .videoFilters(['hflip', { filter: 'fade', options: ['in', '0', '30'] }])
  .outputOptions('-crf 18')
  .outputOptions(['-preset', 'slow'])
  .on('start', line => line.toUpperCase())
  .on('progress', progress => progress.timemark.length)
  .on('error', (error, stdout, stderr) => [error.message, stdout?.length, stderr?.length])
  .on('end', () => {})
  .save('out.mp4');

command.kill();
command.renice();
command.pipe(new PassThrough(), { end: true });
new ffmpeg.FfmpegCommand('in.mp4').run();

async function promises(signal: AbortSignal) {
  const { stdout, stderr } = await ffmpeg('in.mp4').size('50%').run({ to: 'out.mp4', signal });
  await ffmpeg('in.mp4').output('a.mp4').output('b.mp4').run({});
  await ffmpeg('in.mp4').run({ to: new PassThrough() });
  // @ts-expect-error: without options this is the command, not a promise
  ffmpeg('in.mp4').output('out.mp4').run().then(() => {});
  const failed = new Error() as ffmpeg.FfmpegError;
  return [stdout, stderr, failed.exitCode, failed.stderr].join();
}
promises(new AbortController().signal);

async function memory(download: ArrayBuffer): Promise<Buffer> {
  ffmpeg.ffprobe(Buffer.alloc(1), (err, data) => data.format.duration);
  await ffmpeg(new Uint8Array(1)).input(download).run({ to: 'out.mp4' });
  return ffmpeg({ source: Buffer.alloc(1) }).format('mp4').toBuffer({ signal: AbortSignal.timeout(1000) });
}
memory(new ArrayBuffer(1));

ffmpeg.ffprobe('in.mp4', (err, data) => data.streams[0].codec_type);
ffmpeg.getAvailableFilters((err, filters) => filters.anull.multipleInputs === false);

// Without @types/fluent-ffmpeg everything was 'any', so projects also use the function's name as a type
function create(): ffmpeg {
  return ffmpeg('in.mp4').size('50%');
}
create().save('out.mp4');

// @ts-expect-error: the size must be a string
command.size(1080);
// @ts-expect-error: there is no such method
command.sise('50%');
