import { Command } from 'commander';
import { VERSION } from './index.js';

const program = new Command();
program.name('storehub').description('Automate Google Play store releases for Expo apps').version(VERSION);
program.parse();
