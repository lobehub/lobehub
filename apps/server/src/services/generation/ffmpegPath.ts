/**
 * Path of the ffmpeg binary that video generation runs. ffmpeg is a system dependency: the Docker
 * image ships it and sets `FFMPEG_PATH`; other hosts put it on `PATH` or point `FFMPEG_PATH` at it.
 * A deployment that brings its own binary can replace this module.
 */
export const getFfmpegPath = (): string => process.env.FFMPEG_PATH || 'ffmpeg';
