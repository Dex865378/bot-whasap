'use strict';

const fs = require('fs');
const path = require('path');

let native = null;
let loadError = null;

try {
    const addonPath = process.env.DIKY_RUST_ADDON_PATH
        ? path.resolve(process.env.DIKY_RUST_ADDON_PATH)
        : path.join(__dirname, '..', 'native', 'diky_core.node');
    if (fs.existsSync(addonPath)) {
        native = require(addonPath);
    }
} catch (e) {
    loadError = e.message;
    native = null;
}

function isRustActive() {
    return Boolean(native && native.engineVersion);
}

function getInfo() {
    return {
        active: isRustActive(),
        engine: native?.engineVersion || null,
        error: loadError
    };
}

module.exports = {
    native,
    isRustActive,
    getInfo
};
