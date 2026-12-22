// The older RAGE names follow the hashes at https://cdn.rage.mp/public/natives/
// and https://cdn.rage.mp/public/natives2/. Several labels predate GTA's command names.
const hudColourPurple = 21;
export const hudCashMigration = 'GTA ignores this command. Display the balance in your own HUD.';
const integerFlag = value => typeof value === 'boolean' ? Number(value) : value;
const optionalText = value => value === 0 || value === undefined ? null : value;

export function installGameHud(game, { named, check, warn }) {
    const { ui, controls, cam, mobile } = game;

    ui.setTextEntry2 = label => named('beginTextCommandPrint', [label]);
    ui.setTextEntryForWidth = label => named('beginTextCommandGetScreenWidthOfDisplayText', [label]);
    ui.getTextScreenWidth = includeSpaces => named('endTextCommandGetScreenWidthOfDisplayText', [includeSpaces]);
    ui.addTextComponentItemString = label => named('addTextComponentSubstringTextLabel', [label]);
    ui.addTextComponentSubstringLocalized = hash => named('addTextComponentSubstringTextLabelHashKey', [hash]);
    ui.addTextComponentSubstringCash = (cash, separators) => named('addTextComponentFormattedInteger', [cash, separators]);
    ui.setTextLeading = amount => named('setTextLeading', [integerFlag(amount)]);
    ui.setTextChatUnk = disabled => named('mpTextChatDisable', [disabled]);
    ui.getHudComponentPosition = component => named('getHudComponentPosition', [component]);

    ui.hasHeadDisplayLoaded = id => named('isMpGamerTagActive', [id]);
    ui.addTrevorRandomModifier = id => named('isMpGamerTagFree', [id]);
    ui.setHeadDisplayFlag = (id, component, visible) => named('setMpGamerTagVisibility', [id, component, visible, false]);
    ui.hideSpecialAbilityLockonOperation = (ped, cone) => named('setPedAiBlipHasCone', [ped, cone]);

    // 0x9133955F1A2DA957 switches the prologue map. displayRadar is a separate command.
    ui.setMinimapVisible = toggle => named('setMinimapInPrologue', [toggle]);
    ui.respondingAsTemp = zoom => named('setRadarZoomPrecise', [zoom]);
    ui.keyHudColour = (enabled, ped) => named('setMinimapInSpectatorMode', [enabled, ped]);
    ui.setMinimapAttitudeIndicatorLevel = (height, colourArea = false) =>
        named('setFakeMinimapMaxAltimeterHeight', [height, colourArea, hudColourPurple]);
    ui.objectDecalToggle = context => named('pauseMenuDeactivateContext', [context]);
    ui.enableDeathbloodSeethrough = id => named('pauseMenuRedrawInstructionalButtons', [integerFlag(id)]);
    ui.setMultiplayerHudCash = () => {
        check();
        warn('mp.game.ui.setMultiplayerHudCash', hudCashMigration);
    };

    ui.setWarningMessage = (body, buttons, subtext, insert = false, number = -1, first, second, background = true) =>
        named('setWarningMessage', [body, buttons, optionalText(subtext), insert, number,
            optionalText(first), optionalText(second), background, 0]);
    // GTA's extended command accepts the same fields plus an upper button mask.
    // Legacy callers use only the lower mask, label substitutions by default and error number 0.
    const withHeader = (header, body, buttons, subtext, insert = false, number = -1, flags = 0,
        first, second, background = true) => named('setWarningMessageWithHeaderAndSubstringFlagsExtended',
        [header, body, buttons, 0, optionalText(subtext), insert, number, flags,
            optionalText(first), optionalText(second), background, 0]);
    ui.setWarningMessage2 = (header, body, buttons, subtext, insert, number, first, second, background) =>
        withHeader(header, body, buttons, subtext, insert, number, 0, first, second, background);
    ui.setWarningMessage3 = withHeader;

    controls.getControlActionName = (group, action, swap = true) =>
        named('getControlInstructionalButtonsString', [group, action, swap]);
    controls.isInputJustDisabled = group => named('isUsingCursor', [group]);
    cam.animateGameplayCamZoom = (min, max) => named('setThirdPersonCamOrbitDistanceLimitsThisUpdate', [min, max]);
    cam.getIsMultiplayerBrief = state => named('setGameplayHintCameraBlendToFollowPedMediumViewMode', [state]);
    cam.setCamEffect = state => named('setCamDeathFailEffectState', [state]);
    cam.setFollowPedCamCutsceneChat = (name, duration) => {
        named('setFollowPedCamThisUpdate', [name, duration]);
    };
    cam.setTimeIdleDrop = (override, mode) => named('setFollowVehicleCamHighAngleModeEveryUpdate', [override, mode]);
    mobile.setPhoneLean = enabled => named('cellHorizontalModeToggle', [enabled]);
}
