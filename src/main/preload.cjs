const { contextBridge, ipcRenderer } = require('electron');

const invoke = (channel, ...args) => ipcRenderer.invoke(`lili:${channel}`, ...args);

contextBridge.exposeInMainWorld('lili', {
  state: () => invoke('state'),
  onState: callback => {
    const receive = (_event, value) => callback(value);
    ipcRenderer.on('lili:state-change', receive);
    return () => ipcRenderer.removeListener('lili:state-change', receive);
  },
  toggleMic: () => invoke('mic'),
  toggleObservation: () => invoke('observe'),
  mediaError: (type, epoch, reason) => invoke('media-error', type, epoch, reason),
  pushFrame: (epoch, jpeg) => invoke('frame', epoch, jpeg),
  submitVoice: (epoch, wav) => invoke('voice', epoch, wav),
  replyAudio: (id, index) => invoke('reply-audio', id, index),
  replyPlaying: (id, index) => invoke('reply-playing', id, index),
  replyWaiting: (id, index) => invoke('reply-waiting', id, index),
  replyDone: (id, failed) => invoke('reply-done', id, failed),
  settings: () => invoke('open-settings'),
  saveKey: key => invoke('save-key', key),
  forgetKey: () => invoke('forget-key'),
  testKey: key => invoke('test-key', key),
  openKeyPage: () => invoke('key-page'),
  openCitation: url => invoke('citation', url),
  hitRegions: regions => ipcRenderer.send('lili:regions', regions),
  drag: start => ipcRenderer.send('lili:drag', start),
});
