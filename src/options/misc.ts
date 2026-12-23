import type { Command } from '../types';
import path = require('path');
import utils = require('../utils');
import divx = require('../presets/divx');
import flashvideo = require('../presets/flashvideo');
import podcast = require('../presets/podcast');

// Loaded here instead of by name, so that bundlers include them
var includedPresets = new Map([['divx', divx], ['flashvideo', flashvideo], ['podcast', podcast]]);

/*
 *! Miscellaneous methods
 */

export = function(proto: Command) {
  /**
   * Use preset
   *
   * @method FfmpegCommand#preset
   * @category Miscellaneous
   * @aliases usingPreset
   *
   * @param {String|Function} preset preset name or preset function
   */
  proto.usingPreset =
  proto.preset = function(preset) {
    if (typeof preset === 'function') {
      preset(this);
    } else {
      var modulePath: string | undefined;
      try {
        modulePath = path.join(this.options.presets, preset);
        var included = this.options.presets === utils.defaultPresets && includedPresets.get(preset);
        var module = included || require(modulePath);

        if (typeof module.load === 'function') {
          module.load(this);
        } else {
          throw new Error('preset ' + modulePath + ' has no load() function');
        }
      } catch (err) {
        throw new Error('preset ' + modulePath + ' could not be loaded: ' + (err as Error).message);
      }
    }

    return this;
  };
};
