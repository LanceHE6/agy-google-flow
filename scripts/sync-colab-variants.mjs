#!/usr/bin/env node
/**
 * Syncs `colab/google_flow_worker.ipynb` (L4 default) into GPU-targeted variant notebooks
 * (`google_flow_worker_g4.ipynb`, `google_flow_worker_a100.ipynb`) so cells stay byte-for-byte
 * identical and only `metadata.colab.gpuType` differs.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const COLAB_DIR = path.resolve(__dirname, "..", "colab");
const BASE_PATH = path.join(COLAB_DIR, "google_flow_worker.ipynb");

const VARIANTS = [
  { file: "google_flow_worker_g4.ipynb", gpuType: "G4" },
  { file: "google_flow_worker_a100.ipynb", gpuType: "A100" },
  { file: "google_flow_worker_t4.ipynb", gpuType: "T4" },
];

const baseNb = JSON.parse(fs.readFileSync(BASE_PATH, "utf8"));
if (!baseNb?.metadata?.colab) {
  throw new Error("Base notebook is missing metadata.colab");
}
if (baseNb.metadata.colab.gpuType !== "L4") {
  throw new Error(`Expected base notebook gpuType='L4', got '${baseNb.metadata.colab.gpuType}'`);
}

for (const { file, gpuType } of VARIANTS) {
  const variant = structuredClone(baseNb);
  variant.metadata.colab.gpuType = gpuType;
  const outPath = path.join(COLAB_DIR, file);
  fs.writeFileSync(outPath, `${JSON.stringify(variant, null, 2)}\n`, "utf8");
  console.log(`Synced ${file} (gpuType=${gpuType})`);
}
