import util = require('util');
import type Ffmpeg = require('../index');
import type { Command, Output } from './types';
import { EventEmitter } from 'events';

import utils = require('./utils');
import addInputs = require('./options/inputs');
import addAudio = require('./options/audio');
import addVideo = require('./options/video');
import addVideosize = require('./options/videosize');
import addOutput = require('./options/output');
import addCustom = require('./options/custom');
import addMisc = require('./options/misc');
import addProcessor = require('./processor');
import addCapabilities = require('./capabilities');
import addFfprobe = require('./ffprobe');
import addRecipes = require('./recipes');

// Can be called with or without 'new'
interface FfmpegCommandConstructor extends Omit<typeof Ffmpeg, 'FfmpegCommand'> {
  (input?: Ffmpeg.InputSource | Ffmpeg.FfmpegCommandOptions, options?: Ffmpeg.FfmpegCommandOptions): Command;
  new(input?: Ffmpeg.InputSource | Ffmpeg.FfmpegCommandOptions, options?: Ffmpeg.FfmpegCommandOptions): Command;
  prototype: Command;
  FfmpegCommand: FfmpegCommandConstructor;
}


/**
 * Create an ffmpeg command
 *
 * Can be called with or without the 'new' operator, and the 'input' parameter
 * may be specified as 'options.source' instead (or passed later with the
 * addInput method).
 *
 * @constructor
 * @param {String|ReadableStream|Uint8Array|ArrayBuffer} [input] input file path, readable stream, or a Buffer with the data
 * @param {Object} [options] command options
 * @param {Object} [options.logger=<no logging>] logger object with 'error', 'warning', 'info' and 'debug' methods
 * @param {Number} [options.niceness=0] ffmpeg process niceness, ignored on Windows
 * @param {Number} [options.priority=0] alias for `niceness`
 * @param {String} [options.presets="fluent-ffmpeg/lib/presets"] directory to load presets from
 * @param {String} [options.preset="fluent-ffmpeg/lib/presets"] alias for `presets`
 * @param {String} [options.stdoutLines=100] maximum lines of ffmpeg output to keep in memory, use 0 for unlimited
 * @param {Number} [options.timeout=<no timeout>] ffmpeg processing timeout in seconds
 * @param {String|ReadableStream} [options.source=<no input>] alias for the `input` parameter
 */
var FfmpegCommand: FfmpegCommandConstructor = function(this: Command | void, input?: any, options?: any) {
  // Make 'new' optional
  if (!(this instanceof FfmpegCommand)) {
    return new FfmpegCommand(input, options);
  }

  (EventEmitter as any).call(this);

  if (typeof input === 'object' && !('readable' in input) && !utils.isData(input)) {
    // Options object passed directly
    options = input;
  } else {
    // Input passed first
    options = options || {};
    options.source = input;
  }

  // Add input if present
  this._inputs = [];
  if (options.source) {
    this.input(options.source);
  }

  // Add target-less output for backwards compatibility
  this._outputs = [];
  this.output(undefined!);

  // Create argument lists
  this._global = utils.args();
  this._complexFilters = utils.args();

  // Set default option values
  options.stdoutLines = 'stdoutLines' in options ? options.stdoutLines : 100;
  options.presets = options.presets || options.preset || utils.defaultPresets;
  options.niceness = options.niceness || options.priority || 0;

  // Save options
  this.options = options;

  // Setup logger
  this.logger = options.logger || {
    debug: function() {},
    info: function() {},
    warn: function() {},
    error: function() {}
  };
} as any;
util.inherits(FfmpegCommand, EventEmitter);

// The types have always listed the class under this name
FfmpegCommand.FfmpegCommand = FfmpegCommand;


/**
 * Clone an ffmpeg command
 *
 * This method is useful when you want to process the same input multiple times.
 * It returns a new FfmpegCommand instance with the exact same options.
 *
 * All options set _after_ the clone() call will only be applied to the instance
 * it has been called on.
 *
 * @example
 *   var command = ffmpeg('/path/to/source.avi')
 *     .audioCodec('libfaac')
 *     .videoCodec('libx264')
 *     .format('mp4');
 *
 *   command.clone()
 *     .size('320x200')
 *     .save('/path/to/output-small.mp4');
 *
 *   command.clone()
 *     .size('640x400')
 *     .save('/path/to/output-medium.mp4');
 *
 *   command.save('/path/to/output-original-size.mp4');
 *
 * @method FfmpegCommand#clone
 * @return FfmpegCommand
 */
FfmpegCommand.prototype.clone = function(this: Command) {
  var clone = new FfmpegCommand();

  // Clone options and logger
  clone.options = this.options;
  clone.logger = this.logger;

  // Clone inputs
  clone._inputs = this._inputs.map(function(input) {
    return {
      source: input.source,
      isFile: input.isFile,
      isStream: input.isStream,
      options: input.options.clone()
    };
  });

  // Create first output
  if ('target' in this._outputs[0]) {
    // We have outputs set, don't clone them and create first output
    clone._outputs = [];
    clone.output(undefined!);
  } else {
    // No outputs set, clone first output options
    var output: Output = {
      flags: {},
      audio: this._currentOutput.audio.clone(),
      audioFilters: this._currentOutput.audioFilters.clone(),
      video: this._currentOutput.video.clone(),
      videoFilters: this._currentOutput.videoFilters.clone(),
      sizeFilters: this._currentOutput.sizeFilters.clone(),
      options: this._currentOutput.options.clone()
    };
    clone._outputs = [clone._currentOutput = output];

    if (this._currentOutput.sizeData) {
      clone._currentOutput.sizeData = {};
      utils.copy(this._currentOutput.sizeData, clone._currentOutput.sizeData);
    }

    utils.copy(this._currentOutput.flags, clone._currentOutput.flags);
  }

  // Clone argument lists
  clone._global = this._global.clone();
  clone._complexFilters = this._complexFilters.clone();

  return clone;
};


/* Add methods from options submodules */

addInputs(FfmpegCommand.prototype);
addAudio(FfmpegCommand.prototype);
addVideo(FfmpegCommand.prototype);
addVideosize(FfmpegCommand.prototype);
addOutput(FfmpegCommand.prototype);
addCustom(FfmpegCommand.prototype);
addMisc(FfmpegCommand.prototype);


/* Add processor methods */

addProcessor(FfmpegCommand.prototype);


/* Add capabilities methods */

addCapabilities(FfmpegCommand.prototype);

FfmpegCommand.setFfmpegPath = function(path: string) {
  return (new FfmpegCommand()).setFfmpegPath(path);
};

FfmpegCommand.setFfprobePath = function(path: string) {
  return (new FfmpegCommand()).setFfprobePath(path);
};

FfmpegCommand.setFlvtoolPath = function(path: string) {
  return (new FfmpegCommand()).setFlvtoolPath(path);
};

FfmpegCommand.availableFilters =
FfmpegCommand.getAvailableFilters = function(callback: Ffmpeg.FiltersCallback) {
  (new FfmpegCommand()).availableFilters(callback);
};

FfmpegCommand.availableCodecs =
FfmpegCommand.getAvailableCodecs = function(callback: Ffmpeg.CodecsCallback) {
  (new FfmpegCommand()).availableCodecs(callback);
};

FfmpegCommand.availableFormats =
FfmpegCommand.getAvailableFormats = function(callback: Ffmpeg.FormatsCallback) {
  (new FfmpegCommand()).availableFormats(callback);
};

FfmpegCommand.availableEncoders =
FfmpegCommand.getAvailableEncoders = function(callback: Ffmpeg.EncodersCallback) {
  (new FfmpegCommand()).availableEncoders(callback);
};


/* Add ffprobe methods */

addFfprobe(FfmpegCommand.prototype);

FfmpegCommand.ffprobe = function(file: Ffmpeg.InputSource, ...args: any[]) {
  var instance = new FfmpegCommand(file);
  (instance.ffprobe as (...args: any[]) => void)(...args);
};

/* Add processing recipes */

addRecipes(FfmpegCommand.prototype);

export = FfmpegCommand;
