// The web page's entry point (scripts/build-web.mjs bundles it into dist/web/app.js).

import { render } from 'preact';
import { App } from './app.js';
import { createChannel } from './channel.js';
import { Connection } from './connection.js';

const channel = createChannel();
const connection = new Connection(channel.ui);
connection.connect();
render(<App connection={connection} channel={channel} />, document.getElementById('app')!);
