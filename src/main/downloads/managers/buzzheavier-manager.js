const {
  resolveBuzzheavierDownload,
  resolveBuzzheavierWithSession,
  downloadFileWithSession
} = require('./buzzheavier-cookie-bridge');

//Repli historique : il renvoyait l'URL de la page (`/{id}/download?t=…`) comme
//« lien direct », que le moteur de téléchargement rejetait ensuite en 403.
//La résolution doit passer par la session Electron et rendre l'URL du CDN.
async function resolveBuzzheavierDownloadFallback(url) {
  return resolveBuzzheavierWithSession(url);
}

async function downloadBuzzheavierFile(url, destPath, referer) {
  return downloadFileWithSession(url, destPath, referer);
}

module.exports = {
  resolveBuzzheavierDownload,
  resolveBuzzheavierDownloadFallback,
  downloadBuzzheavierFile,
  downloadFileWithSession
};
