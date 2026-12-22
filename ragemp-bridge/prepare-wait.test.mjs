import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { migrateWaits } from './prepare-wait.mjs';

const wait = 'while (!mp.game.streaming.hasAnimDictLoaded("anim")) mp.game.wait(0);';
const listener = body => `gm.events.add("example", function() { ${body} });`;

test('migration preserves fast paths and the minified initializer and bounds polling', async () => {
    const input = listener('for(request();!mp.game.audio.prepareAlarm("a");)mp.game.wait(0);play();');
    const result = migrateWaits(input);
    assert.equal(result.migrated, 1);
    assert.equal(result.remaining, 0);
    assert.equal(migrateWaits(result.source).source, result.source);
    let pending = 0, waits = 0, requests = 0, plays = 0, handler;
    runInNewContext(result.source, {
        gm: { events: { add: (_, fn) => { handler = fn; } } },
        mp: { game: { audio: { prepareAlarm: () => pending-- <= 0 }, waitAsync(ms) { assert.equal(ms, 0); waits++; } } },
        play() { plays++; }, request() { requests++; },
    });
    const first = handler();
    assert.equal(plays, 1);
    await first;
    pending = 3;
    await handler();
    assert.deepEqual([requests, plays, waits], [2, 2, 3]);
    pending = Infinity;
    await assert.rejects(handler(), /polling timeout/);
    assert.deepEqual([requests, plays, waits], [3, 2, 603]);
});

test('paired animation controller stops before the pending continuation can start playback', async () => {
    const input = `({active:false,start:function(){this.active=true;${wait}play()},stop(){this.active=false}})`;
    const result = migrateWaits(input);
    assert.equal(result.migrated, 1);
    let loaded = false, count = 0;
    const controller = runInNewContext(result.source, { play() { count++; },
        mp: { game: { streaming: { hasAnimDictLoaded: () => loaded }, waitAsync() {} } } });
    const pending = controller.start();
    controller.stop();
    loaded = true;
    await pending;
    assert.equal(count, 0);
    await controller.start();
    assert.equal(count, 1);
});

test('NativeUI requests from a synchronous setter and draws on the first ready frame', () => {
    const request = 'mp.game.graphics.requestStreamedTextureDict(this._textureDict,true)';
    for (const loop of [
        request + ';while(!this.IsTextureDictionaryLoaded){mp.game.wait(0);}',
        'for(' + request + ';!this.IsTextureDictionaryLoaded;)mp.game.wait(0)',
    ]) {
        const input = `class Sprite {
            set TextureDict(name){this._textureDict=name;this.LoadTextureDictionary()}
            LoadTextureDictionary(){${loop}}
            get IsTextureDictionaryLoaded(){return mp.game.graphics.hasStreamedTextureDictLoaded(this._textureDict)}
            Draw(key){key=key||this._textureDict;mp.game.graphics.drawSprite(key)}
        }; new Sprite()`;
        const result = migrateWaits(input);
        assert.equal(result.migrated, 1);
        assert.equal(migrateWaits(input.replace('drawSprite', 'drawRect')).migrated, 0);
        let loaded = false;
        const requests = [], draws = [];
        const sprite = runInNewContext(result.source, { mp: { game: { graphics: {
            requestStreamedTextureDict: name => requests.push(name),
            hasStreamedTextureDictLoaded: name => loaded && name === 'texture',
            drawSprite: name => draws.push(name),
        } } } });
        sprite.TextureDict = 'texture';
        sprite.Draw();
        assert.deepEqual(requests, ['texture']);
        assert.deepEqual(draws, []);
        loaded = true;
        sprite.Draw('other');
        sprite.Draw();
        assert.deepEqual(draws, ['texture']);
    }
});

test('unsupported control flow, shadowed APIs, strings, comments and value returns stay intact', () => {
    for (const source of [
        `function start(){${wait}}`, `class Menu { load(){${wait}} }`, listener(wait + 'return false;'),
        listener(wait + 'mp.game.wait(500);'), listener('while (true) mp.game.wait(0);'),
        listener('mp.game.wait(100);'), listener(wait).replace('example', 'render'),
        listener(wait).replace('function()', 'function(mp)'), `function boot({mp}){${listener(wait)}}`,
        listener(wait).replace('mp.game.wait(0)', 'mp.game.wait(100)'), listener(wait).replace('add', 'addProc'),
        listener('/*mp.game.wait(0)*/ console.log("mp.game.wait(0)");'),
    ]) {
        const result = migrateWaits(source);
        assert.equal(result.source, source);
        assert.equal(result.migrated, 0);
    }
});
