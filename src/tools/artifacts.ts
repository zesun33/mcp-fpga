import * as path from "node:path";
import * as fs from "node:fs/promises";
import { randomUUID } from "node:crypto";

// Tools write a unique temporary file. Promote it only after process and
// content checks, so a successful old run cannot mask missing or empty output.
export function stagingName(output: string): string {
  return `.fpga-${randomUUID()}${path.extname(output)}`;
}

export async function finishArtifact(
  base: string,
  staged: string,
  output: string,
  errors: string[],
  top?: string
): Promise<number | undefined> {
  const source = path.join(base, staged);
  try {
    if (errors.length) return;
    const info = await fs.lstat(source);
    if (!info.isFile() || info.size === 0) {
      errors.push(`No nonempty output for ${output}.`);
      return;
    }
    if (top) {
      const netlist = JSON.parse(await fs.readFile(source, "utf8"));
      if (!netlist?.modules?.[top]?.cells) {
        errors.push(`Missing synthesized top module ${top} in ${output}.`);
        return;
      }
    }
    await fs.rename(source, path.resolve(base, output));
    return info.size;
  } catch (e) {
    errors.push(`Could not verify output ${output}: ${String(e)}`);
  } finally {
    await fs.rm(source, { force: true });
  }
}
