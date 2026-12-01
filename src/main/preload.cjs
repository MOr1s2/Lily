const { contextBridge, ipcRenderer } = require('electron');

const invoke = (channel, ...args) => ipcRenderer.invoke(`lily:${channel}`, ...args);

contextBridge.exposeInMainWorld('lily', {
  state: () => invoke('state'),
  onState: callback => {
    const receive = (_event, value) => callback(value);
    ipcRenderer.on('lily:state-change', receive);
    return () => ipcRenderer.removeListener('lily:state-change', receive);
  },
  onBackgroundReply: callback => { ipcRenderer.on('lily:background-reply', (_event, reply) => callback(reply)); },
  toggleMic: () => invoke('mic'),
  toggleObservation: () => invoke('observe'),
  hidePet: () => invoke('hide-pet'),
  randomOutfit: () => invoke('random-outfit'),
  resolveOutfit: (id, keep) => invoke('resolve-outfit', id, keep),
  mediaError: (type, epoch, reason) => invoke('media-error', type, epoch, reason),
  pushFrame: (epoch, jpeg) => invoke('frame', epoch, jpeg),
  speechStarted: epoch => invoke('speech-start', epoch),
  submitVoice: (epoch, wav) => invoke('voice', epoch, wav),
  replyAudio: (id, index) => invoke('reply-audio', id, index),
  replyPlaying: (id, index) => invoke('reply-playing', id, index),
  replyWaiting: (id, index) => invoke('reply-waiting', id, index),
  replyDone: (id, failed) => invoke('reply-done', id, failed),
  settings: () => invoke('open-settings'),
  saveKey: key => invoke('save-key', key),
  forgetKey: () => invoke('forget-key'),
  saveImageKey: (provider, key) => invoke('image-key', provider, key),
  openImageKeyPage: provider => invoke('image-key-page', provider),
  testKey: key => invoke('test-key', key),
  openKeyPage: () => invoke('key-page'),
  checkUpdate: () => invoke('check-update'),
  downloadUpdate: () => invoke('download-update'),
  installUpdate: () => invoke('install-update'),
  onUpdateProgress: callback => {
    ipcRenderer.on('lily:update-progress', (_event, progress) => callback(progress));
  },
  openCitation: url => invoke('citation', url),
  hitRegions: regions => ipcRenderer.send('lily:regions', regions),
  drag: start => ipcRenderer.send('lily:drag', start),
});
