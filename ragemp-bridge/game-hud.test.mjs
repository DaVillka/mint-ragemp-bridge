import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createGameApi } from './native-api.js';
import { nativeMap } from './native-map.generated.js';
import { Vector3 } from './shared.js';

function fixture() {
    const calls = [];
    const warnings = [];
    const game = createGameApi({
        invoke(hash, ...args) {
            const [name, result, params] = nativeMap[hash];
            assert.equal(args.length, params.length, name);
            for (const [i, kind] of params.entries()) {
                if (kind === 'Bool') assert.equal(typeof args[i], 'boolean', name);
                if (kind === 'Int' || kind === 'Handle' || kind === 'Hash') assert.ok(Number.isInteger(args[i]), name);
                if (kind === 'String' && args[i] !== null) assert.equal(typeof args[i], 'string', name);
            }
            calls.push([hash, ...args]);
            if (result === 'Float') return 0.125;
            if (result === 'String') return 't_ENTER';
            if (result === 'Bool') return true;
            if (result === 'Vector3') return { x: 0.5, y: 0.25, z: 0 };
        },
    }, value => value?.handle ?? value, undefined, { logWarning: message => warnings.push(message) });
    return { game, calls, warnings };
}

test('RAGE text commands keep the width, print and GXT substring operations distinct', () => {
    const { game: { ui }, calls } = fixture();
    ui.setTextEntryForWidth('STRING');
    ui.addTextComponentItemString('HUD_KEY');
    ui.addTextComponentSubstringLocalized(-1);
    ui.addTextComponentSubstringCash(12000, 1);
    assert.equal(ui.getTextScreenWidth(false), 0.125);
    ui.setTextEntry2('STRING');
    ui.setTextLeading(true);
    ui.setTextLeading(-3);
    ui.setTextChatUnk(false);
    assert.deepEqual(calls, [
        ['0x54CE8AC98E120CAB', 'STRING'],
        ['0xC63CD5D2920ACBE7', 'HUD_KEY'],
        ['0x17299B63C7683A2B', 0xffffffff],
        ['0x0E4C749FF9DE9CC4', 12000, true],
        ['0x85F061DA64ED2F67', false],
        ['0xB87A37EEB7FAA67D', 'STRING'],
        ['0xA50ABC31E3CDFAFF', 1],
        ['0xA50ABC31E3CDFAFF', -3],
        ['0x1DB21A44B09E8BA3', false],
    ]);
});

test('legacy HUD hashes preserve map mode, tag flags, ped handles and native vector results', () => {
    const { game: { ui }, calls } = fixture();
    assert.deepEqual(ui.getHudComponentPosition(6), new Vector3(0.5, 0.25, 0));
    assert.equal(ui.hasHeadDisplayLoaded(3), true);
    assert.equal(ui.addTrevorRandomModifier(4), true);
    ui.setHeadDisplayFlag(2, 7, true);
    ui.hideSpecialAbilityLockonOperation({ handle: 91 }, false);
    ui.keyHudColour(true, { handle: 77 });
    ui.setMinimapVisible(true);
    ui.respondingAsTemp(40.25);
    ui.setMinimapAttitudeIndicatorLevel(120, true);
    ui.objectDecalToggle(-2);
    ui.enableDeathbloodSeethrough(false);
    assert.deepEqual(calls, [
        ['0x223CA69A8C4417FD', 6],
        ['0x4E929E7A5796FD26', 3],
        ['0x595B5178E412E199', 4],
        ['0x63BB75ABEDC1F6A0', 2, 7, true, false],
        ['0x3EED80DFF7325CAA', 91, false],
        ['0x1A5CD7752DD28CD3', true, 77],
        ['0x9133955F1A2DA957', true],
        ['0xBD12C5EEE184C337', 40.25],
        ['0xD201F3FF917A506D', 120, true, 21],
        ['0x444D8CF241EC25C5', 0xfffffffe],
        ['0x4895BDEA16E7C080', 0],
    ]);
});

test('warning commands preserve the GTA defaults, empty strings and literal substitution flags', () => {
    const { game: { ui }, calls } = fixture();
    ui.setWarningMessage('BODY', 3, 'SUB', false, -1, 0, 0, false);
    ui.setWarningMessage2('TITLE', 'BODY', 4, null, true, 0, '', 'KEY', true);
    ui.setWarningMessage3('TITLE', 'BODY', 8, 'SUB', false, 3, 2, 'KEY', 'literal', false);
    ui.setWarningMessage3('TITLE', 'BODY', 1);
    assert.deepEqual(calls, [
        ['0x7B1776B3B53F8D74', 'BODY', 3, 'SUB', false, -1, null, null, false, 0],
        ['0x15803FEC3B9A872B', 'TITLE', 'BODY', 4, 0, null, true, 0, 0, '', 'KEY', true, 0],
        ['0x15803FEC3B9A872B', 'TITLE', 'BODY', 8, 0, 'SUB', false, 3, 2, 'KEY', 'literal', false, 0],
        ['0x15803FEC3B9A872B', 'TITLE', 'BODY', 1, 0, null, false, -1, 0, null, null, true, 0],
    ]);
});

test('input, camera and cellphone aliases dispatch by the original RAGE hashes', () => {
    const { game: { controls, cam, mobile }, calls } = fixture();
    assert.equal(controls.getControlActionName(2, 201, false), 't_ENTER');
    assert.equal(controls.isInputJustDisabled(0), true);
    cam.animateGameplayCamZoom(0.25, 10);
    cam.getIsMultiplayerBrief(false);
    cam.setCamEffect(1);
    assert.equal(cam.setFollowPedCamCutsceneChat('FOLLOW_PED', 250), undefined);
    cam.setTimeIdleDrop(true, false);
    mobile.setPhoneLean(true);
    assert.deepEqual(calls, [
        ['0x0499D7B09FC9B407', 2, 201, false],
        ['0x13337B38DB572509', 0],
        ['0xDF2E1F7742402E81', 0.25, 10],
        ['0xE3433EADAAF7EE40', false],
        ['0x80C8B1846639BB19', 1],
        ['0x44A113DD6FFC48D1', 'FOLLOW_PED', 250],
        ['0x9DFE13ECDC1EC196', true, false],
        ['0x44E44169EF70138E', true],
    ]);
});

test('the empty GTA cash command warns once and all paths reject use after disposal', () => {
    const { game, calls, warnings } = fixture();
    game.ui.setMultiplayerHudCash(100, 0);
    game.ui.setMultiplayerHudCash(200, 1);
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /setMultiplayerHudCash.*own HUD/);
    game.dispose();
    assert.throws(() => game.ui.setMultiplayerHudCash(50, 0), /disposed/);
    assert.throws(() => game.ui.setWarningMessage2('TITLE', 'BODY', 1), /disposed/);
    assert.throws(() => game.cam.setCamEffect(0), /disposed/);
    assert.throws(() => game.controls.isInputJustDisabled(0), /disposed/);
    assert.throws(() => game.mobile.setPhoneLean(false), /disposed/);
    assert.deepEqual(calls, []);
});
