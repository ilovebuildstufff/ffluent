import type { ChildProcess, SpawnOptions } from 'child_process';
import type { Readable, Writable } from 'stream';
import type Ffmpeg = require('../index');

/*
 *! Types used inside the library, the public ones are in index.d.ts
 */

// Called with an error, or with null and a result.  Only use the result when there is no error.
export type Callback<T> = (err: Error | null, result: T) => void;

// Called with an error, or with nothing
export type DoneCallback = (err?: Error | null) => void;

// Only errors from ffmpeg itself have the details
export type FfmpegError = Error & Partial<Omit<Ffmpeg.FfmpegError, keyof Error>>;

export interface ArgList {
  (...args: any[]): void;
  clear(): void;
  get(): any[];
  find(arg: string, count?: number): any[] | undefined;
  remove(arg: string, count?: number): void;
  clone(): ArgList;
}

export interface Input {
  // An ArrayBuffer is turned into a Uint8Array
  source: string | Readable | NodeJS.ArrayBufferView;
  // File with the data of 'source', while something uses it
  temp?: { users: number; ready: Promise<string>; path?: string; dir?: string };
  isFile: boolean;
  isStream: boolean;
  options: ArgList;
}

export interface SizeData {
  size?: string;
  aspect?: number;
  pad?: string | false;
}

export interface OutputArgLists {
  audio: ArgList;
  audioFilters: ArgList;
  video: ArgList;
  videoFilters: ArgList;
  sizeFilters: ArgList;
  options: ArgList;
}

export interface Output extends OutputArgLists {
  // The key is missing until a target is set
  target?: string | Writable;
  isFile?: boolean;
  pipeopts?: { end?: boolean };
  flags: { flvmeta?: boolean };
  sizeData?: SizeData;
}

export interface LinesRing {
  callback(cb: (line: string) => void): void;
  append(str: string | Buffer): void;
  get(): string;
  close(): void;
}

export interface FfmpegSpawnOptions extends SpawnOptions {
  niceness?: number;
  captureStdout?: boolean;
  stdoutLines?: number;
}

export type ProcessCallback = (ffmpegProc: ChildProcess, stdoutRing: LinesRing, stderrRing: LinesRing) => void;

// The rings are undefined when ffmpeg could not be started, which always comes with an error
export type SpawnEndCallback = (err: Error | null, stdoutRing: LinesRing, stderrRing: LinesRing) => void;

export interface Internals {
  options: Ffmpeg.FfmpegCommandOptions & { presets: string };
  logger: Ffmpeg.FfmpegCommandLogger;
  ffmpegProc?: ChildProcess;
  processTimer?: NodeJS.Timeout;

  _inputs: Input[];
  _currentInput?: Input;
  _outputs: Output[];
  _currentOutput: Output;
  _global: ArgList;
  _complexFilters: ArgList;
  _ffprobeData?: Ffmpeg.FfprobeData;

  _forgetPaths(): void;
  _getFfmpegPath(callback: Callback<string>): void;
  _getFfprobePath(callback: Callback<string>): void;
  _getFlvtoolPath(callback: Callback<string>): void;
  _checkCapabilities(callback: DoneCallback): void;
  _hasVsync(callback: Callback<boolean>): void;
  _getArguments(fpsMode?: string): any[];
  _prepare(callback: Callback<string[]>, readMetadata?: boolean): void;
  _spawnFfmpeg(args: any[], endCB: SpawnEndCallback): void;
  _spawnFfmpeg(args: any[], options: FfmpegSpawnOptions, endCB: SpawnEndCallback): void;
  _spawnFfmpeg(args: any[], options: FfmpegSpawnOptions, processCB: ProcessCallback, endCB: SpawnEndCallback): void;
}

export type Command = Ffmpeg.FfmpegCommand & Internals;
