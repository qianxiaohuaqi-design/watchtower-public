#!/usr/bin/env node
import { backupData } from './backup.js';

const result = await backupData();
console.log(JSON.stringify(result, null, 2));
