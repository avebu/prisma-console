#!/usr/bin/env node
import pkg from "../package.json";
import { runCli } from "./index";

void runCli(process.argv.slice(2), pkg.version)
  .then((exitCode) => {
    process.exitCode = exitCode;
  })
  .catch((error) => {
    process.stderr.write(`${(error as Error).message}\n`);
    process.exitCode = 1;
  });
