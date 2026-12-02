/* global URL, module */
const YOUTUBE_VIDEO_URL_ERROR = 'Ingresá un enlace válido de un video o Short de YouTube.';
const youtubeHosts = new Set(['youtube.com', 'www.youtube.com', 'm.youtube.com']);
const videoIdPattern = /^[A-Za-z0-9_-]{11}$/;

/** @param {string} input @returns {string | null} */
function extractYouTubeVideoId(input) {
  const value = input.trim();
  // Check the original host and path before the URL parser can normalize them.
  const parts = /^https:\/\/([^/?#]+)(\/[^?#]*)?(?=[?#]|$)/i.exec(value);
  if (!parts || /[\s\p{Cc}\\<>]|%(?![0-9a-f]{2})/iu.test(value)) return null;

  const host = parts[1].toLowerCase();
  const path = parts[2] ?? '';
  let id;
  if (host === 'youtu.be') {
    id = /^\/([^/]+)\/?$/.exec(path)?.[1];
  } else if (youtubeHosts.has(host)) {
    id = path === '/watch'
      ? new URL(value).searchParams.get('v')
      : /^\/shorts\/([^/]+)\/?$/.exec(path)?.[1];
  }

  return id && videoIdPattern.test(id) ? id : null;
}

module.exports = { extractYouTubeVideoId, YOUTUBE_VIDEO_URL_ERROR };
