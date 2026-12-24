'use strict'
const { contextBridge, ipcRenderer } = require('electron')
if (process.isMainFrame) {
  const command = (action) => ipcRenderer.invoke('with:window', action)
  contextBridge.exposeInMainWorld('withDesktop', {
    opticalText: process.platform==='win32' ? value=>ipcRenderer.invoke('with:agent-tool','ocr',value) : undefined,
    readPublicPage: (value,id=crypto.randomUUID())=>ipcRenderer.invoke('with:agent-tool','read-url',value,id),
    publicSearch: (value,id=crypto.randomUUID())=>ipcRenderer.invoke('with:agent-tool','search',value,id),
    cancelSearch: id=>ipcRenderer.invoke('with:agent-tool','cancel-search',null,id),
    project: (scope, input) => ipcRenderer.invoke('with:project', scope, input),
    executionMode: (value) => ipcRenderer.invoke('with:mode', typeof value === 'boolean' ? value : undefined),
    connection: input => ipcRenderer.invoke('with:connections',input),
    mounted: () => command('mounted'),
    update: action => {
      if (['status','check','enable','disable','restart','apply'].includes(action)) return command('update-'+action)
    },
    hub: (action, input) => {
      if (['overview','submit-feedback','vote-feedback','delete-feedback','report-agent-issue'].includes(action)) return ipcRenderer.invoke('with:hub', action, input)
    },
    storage: action => {
      if (['info','open','migrate','reset'].includes(action)) return ipcRenderer.invoke('with:storage', action)
    },
    retention: () => command('retention'),
    remember: (enabled) => command(enabled === true ? 'retain' : 'temporary'),
    minimize: () => command('minimize'),
    toggle: () => command('toggle'),
    close: () => command('close'),
    open: (page) => {
      if (['website', 'account', 'prices', 'ranking', 'cloud', 'community', 'store'].includes(page)) return command(page)
    },
    site: (action, input) => ipcRenderer.invoke('with:site',action,input),
    observeIdentity: callback => {
      const notify = () => callback()
      ipcRenderer.on('with:identity', notify)
      return () => ipcRenderer.removeListener('with:identity', notify)
    },
    observeSite: callback => {
      const notify = (_event, state) => callback(state)
      ipcRenderer.on('with:site-state', notify)
      return () => ipcRenderer.removeListener('with:site-state', notify)
    },
    observeProjectOutput: callback => {
      const notify = (_event, payload) => callback(payload)
      ipcRenderer.on('with:project-output', notify)
      return () => ipcRenderer.removeListener('with:project-output', notify)
    },
    observe: (callback) => {
      const notify = (_event, maximized) => callback(Boolean(maximized))
      ipcRenderer.on('with:window-state', notify)
      return () => ipcRenderer.removeListener('with:window-state', notify)
    },
  })
}
