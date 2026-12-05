var exec = require('cordova/exec');
function call(action, args) {
    return new Promise(function (resolve, reject) {
        exec(resolve, reject, 'MetersNative', action, args || []);
    });
}
module.exports = {
    sync: function (cfg) { return call('sync', [cfg]); },
    status: function () { return call('status'); },
    requestNotifications: function () { return call('requestNotifications'); },
    requestBattery: function () { return call('requestBattery'); },
    openSettings: function (kind) { return call('openSettings', [kind]); },
    testNotification: function () { return call('testNotification'); },
    copy: function (text) { return call('copy', [text]); },
    saveFile: function (name, content, mime, isBase64) { return call('saveFile', [name, content, mime, isBase64]); },
    openFile: function (uri, mime) { return call('openFile', [uri, mime]); },
    shareFile: function (uri, mime) { return call('shareFile', [uri, mime]); },
    chooseFolder: function () { return call('chooseFolder'); },
    writeBackup: function (name, content) { return call('writeBackup', [name, content]); },
    releaseFolder: function () { return call('releaseFolder'); }
};
