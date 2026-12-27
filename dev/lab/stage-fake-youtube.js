// Handed out by dev/test/stage.test.mjs instead of https://www.youtube.com/iframe_api: the same words, but the player is
// stage-service.html and a video is a tone. "tone_000440" plays 440 Hz; "refused_101" may not be embedded.
window.YT = {
  Player: class {
    constructor(el, { events }) {
      const frame = Object.assign(document.createElement('iframe'), { allow: 'autoplay', src: `http://127.0.0.1:${location.port}/dev/lab/stage-service.html` });
      el.replaceWith(frame);
      this.tell = data => frame.contentWindow.postMessage(data, '*');
      this.frame = frame;
      this.events = events;
      this.at = this.of = 0;
      this.heard = e => {
        if (e.source !== frame.contentWindow || !e.data.lab) return;
        this.at = e.data.at;
        this.of = e.data.of;
        if (e.data.ready) events.onReady({ target: this });
        if (e.data.blocked) events.onAutoplayBlocked({ target: this });
        if ('state' in e.data) events.onStateChange({ target: this, data: e.data.state });
      };
      addEventListener('message', this.heard);
    }
    loadVideoById({ videoId, startSeconds }) {
      this.id = videoId;
      this.at = startSeconds;
      if (videoId === 'refused_101') { this.tell({ pause: true }); setTimeout(() => this.events.onError({ data: 101 }), 50); return; }
      this.tell({ load: +videoId.slice(5), start: startSeconds });
    }
    playVideo() { this.tell({ play: true }); }
    pauseVideo() { this.tell({ pause: true }); }
    seekTo(s) { this.at = s; this.tell({ seek: s }); }
    getCurrentTime() { return this.at; }
    getDuration() { return this.of; }
    getVideoUrl() { return 'https://www.youtube.com/watch?v=' + this.id; }
    getPlaylist() { return null; }
    getPlaylistIndex() { return -1; }
    destroy() { removeEventListener('message', this.heard); this.frame.remove(); }
  },
};
setTimeout(() => window.onYouTubeIframeAPIReady());
