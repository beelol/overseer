#!/usr/bin/env node
// Same two actual builds and real installer as AC214, through the automatic
// controller and the extension's capability dispatcher. No native banner or
// launchd job is posted/installed; those checks are recorded separately.
process.env.OVERSEER_DEPLOY_AUTO_TEST='1';
require('./run');
