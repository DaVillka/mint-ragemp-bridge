mp.events.add('bridge:welcome', message => mp.console.logInfo(message));
mp.events.add('bridge:pong', message => mp.console.logInfo('pong:', message));
mp.events.add('playerReady', async () => {
    mp.events.callRemote('bridge:ping', 'hello');
    mp.console.logInfo('RPC sum:', await mp.events.callRemoteProc('bridge:sum', 2, 3));
    mp.console.logInfo('GTA timer:', mp.game.invoke('0x9CD27B0045628463'));
});

let browser;
mp.keys.bind(0x76, false, () => {
    if (browser) {
        browser.destroy();
        browser = undefined;
        mp.gui.cursor.show(false, false);
    } else {
        browser = mp.browsers.new('package://ui/index.html');
        browser.inputEnabled = true;
        mp.gui.cursor.show(true, true);
    }
});
mp.events.add('browserDomReady', view => view.call('bridge:message', 'MiNT WebView ↔ mp.events'));
mp.events.add('bridge:browserPing', () => browser?.call('bridge:message', 'Browser event received.'));
