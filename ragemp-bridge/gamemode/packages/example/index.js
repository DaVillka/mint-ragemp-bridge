mp.events.add('playerReady', player => {
    player.call('bridge:welcome', ['RAGE API is running on MiNT Multiplayer.']);
});

mp.events.add('bridge:ping', (player, message) => {
    player.call('bridge:pong', [message]);
});

mp.events.addProc('bridge:sum', (_player, left, right) => {
    if (!Number.isFinite(left) || !Number.isFinite(right)) throw new TypeError('Expected finite numbers');
    return left + right;
});
