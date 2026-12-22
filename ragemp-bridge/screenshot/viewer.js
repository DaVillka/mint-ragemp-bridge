const host = window.mint;
const channel = 'mint:ragemp:image:';
host.on(channel + 'show', (id, url) => {
    if (!Number.isSafeInteger(id) || typeof url !== 'string' || url.includes('..')
        || !/^http:\/\/screenshots\/[\w-][\w.-]*\.(?:png|jpe?g|bmp)$/iu.test(url)) return;
    const image = new Image();
    image.onload = () => host.emit(channel + 'result', id, true);
    image.onerror = () => host.emit(channel + 'result', id, false);
    document.body.replaceChildren(image);
    image.src = url;
});
host.emit(channel + 'open');
