export const CATEGORIES = Object.freeze({
  ALL: 'all',
  IMAGE: 'image',
  VIDEO: 'video',
  AUDIO: 'audio',
  OTHER: 'other'
});

export const STORAGE_KEYS = Object.freeze({
  SETTINGS: 'mediascope_settings',
  DOWNLOAD_STATE: 'mediascope_download_state',
  SESSION_SCAN_PREFIX: 'mediascope_scan_'
});

export const DEFAULT_SETTINGS = Object.freeze({
  saveSubfolder: 'MediaScope',
  groupByDomain: true,
  conflictAction: 'uniquify',
  maxConcurrentDownloads: 3,
  autoProbeHeaders: true,
  autoParseManifests: true,
  deduplicateExact: true,
  includeDataUris: true,
  includeBlobUris: true,
  hideTinyIcons: false
});

export const RESTRICTED_URL_PREFIXES = Object.freeze([
  'chrome://',
  'chrome-extension://',
  'chrome-search://',
  'devtools://',
  'edge://',
  'about:',
  'view-source:',
  'https://chromewebstore.google.com/',
  'https://chrome.google.com/webstore'
]);

export const EXTENSION_TO_MIME = Object.freeze({
  // Images
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  jpe: 'image/jpeg',
  jfif: 'image/jpeg',
  png: 'image/png',
  apng: 'image/apng',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  svg: 'image/svg+xml',
  svgz: 'image/svg+xml',
  ico: 'image/x-icon',
  cur: 'image/x-icon',
  bmp: 'image/bmp',
  tif: 'image/tiff',
  tiff: 'image/tiff',
  heic: 'image/heic',
  heif: 'image/heif',
  jxl: 'image/jxl',

  // Videos
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  webm: 'video/webm',
  ogv: 'video/ogg',
  mov: 'video/quicktime',
  mkv: 'video/x-matroska',
  avi: 'video/x-msvideo',
  flv: 'video/x-flv',
  wmv: 'video/x-ms-wmv',
  ts: 'video/mp2t',
  m2ts: 'video/mp2t',
  m4s: 'video/iso.segment',
  '3gp': 'video/3gpp',
  '3g2': 'video/3gpp2',

  // Audio
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  wave: 'audio/wav',
  ogg: 'audio/ogg',
  oga: 'audio/ogg',
  opus: 'audio/opus',
  aac: 'audio/aac',
  m4a: 'audio/mp4',
  flac: 'audio/flac',
  weba: 'audio/webm',
  mid: 'audio/midi',
  midi: 'audio/midi',
  aif: 'audio/aiff',
  aiff: 'audio/aiff',
  wma: 'audio/x-ms-wma',

  // Manifests & captions / other
  m3u8: 'application/vnd.apple.mpegurl',
  m3u: 'audio/x-mpegurl',
  mpd: 'application/dash+xml',
  vtt: 'text/vtt',
  srt: 'application/x-subrip',
  ass: 'text/x-ssa',
  ttml: 'application/ttml+xml',
  ism: 'application/vnd.ms-sstr+xml',
  f4m: 'application/f4m+xml',
  json: 'application/json',
  pdf: 'application/pdf'
});

export const MIME_TO_EXTENSION = Object.freeze({
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/pjpeg': 'jpg',
  'image/png': 'png',
  'image/apng': 'apng',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/avif': 'avif',
  'image/svg+xml': 'svg',
  'image/x-icon': 'ico',
  'image/vnd.microsoft.icon': 'ico',
  'image/bmp': 'bmp',
  'image/tiff': 'tiff',
  'image/heic': 'heic',
  'image/heif': 'heif',
  'image/jxl': 'jxl',

  'video/mp4': 'mp4',
  'video/webm': 'webm',
  'video/ogg': 'ogv',
  'video/quicktime': 'mov',
  'video/x-matroska': 'mkv',
  'video/x-msvideo': 'avi',
  'video/x-flv': 'flv',
  'video/mp2t': 'ts',
  'video/3gpp': '3gp',
  'video/3gpp2': '3g2',
  'video/iso.segment': 'm4s',

  'audio/mpeg': 'mp3',
  'audio/mp3': 'mp3',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/wave': 'wav',
  'audio/ogg': 'ogg',
  'audio/opus': 'opus',
  'audio/aac': 'aac',
  'audio/mp4': 'm4a',
  'audio/x-m4a': 'm4a',
  'audio/flac': 'flac',
  'audio/webm': 'weba',
  'audio/midi': 'mid',
  'audio/aiff': 'aiff',

  'application/vnd.apple.mpegurl': 'm3u8',
  'application/x-mpegurl': 'm3u8',
  'audio/mpegurl': 'm3u8',
  'audio/x-mpegurl': 'm3u8',
  'application/dash+xml': 'mpd',
  'text/vtt': 'vtt',
  'application/x-subrip': 'srt',
  'application/ttml+xml': 'ttml',
  'application/json': 'json',
  'application/pdf': 'pdf'
});

export const IMAGE_EXTENSIONS = new Set([
  'jpg', 'jpeg', 'jpe', 'jfif', 'png', 'apng', 'gif', 'webp',
  'avif', 'svg', 'svgz', 'ico', 'cur', 'bmp', 'tif', 'tiff',
  'heic', 'heif', 'jxl'
]);

export const VIDEO_EXTENSIONS = new Set([
  'mp4', 'm4v', 'webm', 'ogv', 'mov', 'mkv', 'avi',
  'flv', 'wmv', 'ts', 'm2ts', 'm4s', '3gp', '3g2'
]);

export const AUDIO_EXTENSIONS = new Set([
  'mp3', 'wav', 'wave', 'ogg', 'oga', 'opus', 'aac',
  'm4a', 'flac', 'weba', 'mid', 'midi', 'aif', 'aiff', 'wma'
]);

export const MANIFEST_EXTENSIONS = new Set(['m3u8', 'mpd', 'ism', 'f4m']);

export const CAPTION_EXTENSIONS = new Set(['vtt', 'srt', 'ass', 'ttml']);

export const WINDOWS_RESERVED_NAMES = new Set([
  'CON', 'PRN', 'AUX', 'NUL',
  'COM1', 'COM2', 'COM3', 'COM4', 'COM5', 'COM6', 'COM7', 'COM8', 'COM9',
  'LPT1', 'LPT2', 'LPT3', 'LPT4', 'LPT5', 'LPT6', 'LPT7', 'LPT8', 'LPT9'
]);

export const SOURCE_GROUP_MAP = Object.freeze({
  'dom-img': 'dom',
  'dom-video': 'dom',
  'dom-audio': 'dom',
  'dom-poster': 'dom',
  'dom-track': 'dom',
  'dom-object': 'dom',
  'dom-svg-image': 'dom',
  'dom-link-icon': 'dom',
  'dom-link-preload': 'dom',
  'dom-picture': 'picture',
  'dom-srcset': 'picture',
  'css-bg': 'css',
  'css-pseudo': 'css',
  'css-mask': 'css',
  'performance': 'performance',
  'meta-og': 'meta',
  'meta-twitter': 'meta',
  'json-ld': 'meta',
  'iframe-dom': 'iframe',
  'iframe-meta': 'iframe',
  'manifest-hls': 'manifest',
  'manifest-dash': 'manifest',
  'manifest-variant': 'manifest',
  'inline-script': 'manifest',
  'network': 'network'
});
