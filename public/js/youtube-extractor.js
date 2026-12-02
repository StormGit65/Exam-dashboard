// YouTube URL helper utilities (adapted from STUDY-APP)

async function extractYouTubeAudio() {
  throw new Error('YouTube audio extraction is not supported. Please use direct MP3 links instead.');
}

function extractYouTubeId(url) {
  if (!url) return null;
  let match = url.match(/(?:youtube\.com\/watch\?v=)([^&\n?#]+)/);
  if (match) return match[1];
  match = url.match(/(?:youtu\.be\/)([^&\n?#]+)/);
  if (match) return match[1];
  match = url.match(/(?:youtube\.com\/live\/)([^&\n?#]+)/);
  if (match) return match[1];
  match = url.match(/(?:youtube\.com\/shorts\/)([^&\n?#]+)/);
  if (match) return match[1];
  match = url.match(/(?:youtube\.com\/embed\/)([^&\n?#]+)/);
  if (match) return match[1];
  return null;
}

function getYouTubeAlternatives(url) {
  const videoId = extractYouTubeId(url);
  return {
    message: 'YouTube audio extraction is not supported.',
    suggestions: [
      'Use direct MP3 links from audio hosting services',
      'Download the audio manually and add it as a local file',
      'Use streaming services that provide direct audio URLs'
    ],
    videoId,
    youtubeUrl: url
  };
}

window.extractYouTubeAudio = extractYouTubeAudio;
window.getYouTubeAlternatives = getYouTubeAlternatives;
window.extractYouTubeId = extractYouTubeId;
