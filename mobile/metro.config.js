// Metro (the app's bundler) also watches Keo's shared code (../src/shared): the phone, the PC and
// Keo Cloud use the same message formats from there.
const path = require('path');
const { getDefaultConfig } = require('expo/metro-config');

const config = getDefaultConfig(__dirname);
config.watchFolders = [path.resolve(__dirname, '..', 'src', 'shared')];
module.exports = config;
