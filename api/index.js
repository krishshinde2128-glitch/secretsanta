import { createApp } from '../src/server.js';

let appInstance = null;

function getApp() {
  if (!appInstance) {
    appInstance = createApp();
  }
  return appInstance;
}

export default async function handler(req, res) {
  return getApp().handleRequest(req, res);
}
