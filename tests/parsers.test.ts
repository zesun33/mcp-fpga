import test from "node:test";
import assert from "node:assert/strict";
import { parseNextpnrReport, parseYosysStats } from "../src/parsers/nextpnr.js";
import { resolvePreset, listBoards } from "../src/boards.js";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { ToolRunner } from "../src/runner.js";
import { runFpgaSynth } from "../src/tools/synth.js";
import { runFpgaPnr } from "../src/tools/pnr.js";
import { pickProgrammer, runFpgaBitstream, runFpgaProgram } from "../src/tools/bitstream.js";

test("parseNextpnrReport reads utilization and fmax", () => {
  const report = JSON.stringify({
    utilization: {
      ICESTORM_LC: { available: 7680, used: 28 },
      SB_IO: { available: 256, used: 2 },
    },
    fmax: {
      "clk$SB_IO_IN_$glb_clk": { achieved: 194.36, constraint: 12 },
    },
  });
  const parsed = parseNextpnrReport(report);
  assert.equal(parsed.utilization?.ICESTORM_LC.available, 7680);
  assert.equal(parsed.utilization?.ICESTORM_LC.used, 28);
  assert.equal(parsed.fmax?.["clk$SB_IO_IN_$glb_clk"].achievedMhz, 194.36);
  assert.deepEqual(parseNextpnrReport("not json"), {});
});

test("parseYosysStats reads cell and wire counts", () => {
  const stats = parseYosysStats("   Number of wires: 14\n   Number of cells: 24\n");
  assert.equal(stats.cells, 24);
  assert.equal(stats.wires, 14);
  assert.deepEqual(parseYosysStats("nothing"), {});
});

test("board presets resolve case-insensitively", () => {
  assert.equal(resolvePreset("icebreaker")?.device, "up5k");
  assert.equal(resolvePreset("ICEBREAKER")?.package, "sg48");
  assert.equal(resolvePreset("nope"), undefined);
  assert.ok(listBoards().length >= 4);
  assert.ok(listBoards().some((b) => b.family === "ecp5"));
});

test("pickProgrammer routes ECP5 bitstreams to openFPGALoader", () => {
  assert.equal(pickProgrammer("blink.bin"), "iceprog");
  assert.equal(pickProgrammer("blink.bit"), "openFPGALoader");
  assert.equal(pickProgrammer("blink.svf"), "openFPGALoader");
});

test("stale outputs cannot satisfy synth, place-only or empty packing runs", async () => {
  const cwd = await fs.mkdtemp(path.resolve("fixtures", "stale-"));
  try {
    const runner = new ToolRunner();
    for (const file of ["old.json", "old.asc", "old.bin"]) await fs.writeFile(path.join(cwd, file), "stale");
    runner.execute = async (cmd, args) => {
      if (cmd === "icepack") await fs.writeFile(path.join(cwd, args[1]), "");
      if (cmd === "nextpnr-ice40") await fs.writeFile(path.join(cwd, args[args.indexOf("--asc") + 1]), "partial");
      return { stdout: "Placement completed", stderr: "", exitCode: 0, timedOut: false };
    };
    const synth = await runFpgaSynth(runner, { cwd, verilogSources: ["source.v"], topModule: "top", outputJson: "old.json" });
    const route = await runFpgaPnr(runner, { cwd, jsonNetlist: "old.json", board: "icebreaker", outputFile: "old.asc" });
    const packed = await runFpgaBitstream(runner, { cwd, inputFile: "old.asc", outputFile: "old.bin" });
    for (const result of [synth, route, packed]) assert.equal(result.success, false);
    assert.match(route.errors.join(" "), /completion marker/);
    assert.match(packed.errors.join(" "), /nonempty/);
    assert.deepEqual((await fs.readdir(cwd)).sort(), ["old.asc", "old.bin", "old.json"]);
    for (const file of ["old.json", "old.asc", "old.bin"]) assert.equal(await fs.readFile(path.join(cwd, file), "utf8"), "stale");
  } finally {
    await fs.rm(cwd, { recursive: true, force: true });
  }
});

test("dry-run never launches the programmer and a mocked timeout cannot report programmed", async () => {
  const runner = new ToolRunner();
  runner.execute = async () => { throw new Error("unexpected programmer call"); };
  const preview = await runFpgaProgram(runner, { bitstreamFile: "design.bit" });
  assert.equal(preview.programStatus, "PLANNED");
  assert.equal(preview.flashed, false);
  assert.match(preview.warnings[0], /openFPGALoader design.bit/);
  runner.execute = async () => ({ stdout: "", stderr: "", exitCode: 0, timedOut: true });
  const timeout = await runFpgaProgram(runner, { bitstreamFile: "design.bit", dryRun: false });
  assert.equal(timeout.programStatus, "FAILED");
  assert.equal(timeout.flashed, false);
  assert.equal(timeout.success, false);
});
