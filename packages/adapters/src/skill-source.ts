import { createHash } from "node:crypto";
import { lstat, readFile, realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve } from "node:path";
import { normalizeError, type LanternLogger } from "@lantern/observability";

export type ImportedSkill = {
  sourcePath: string;
  content: string;
  contentSha256: string;
  upstreamRevision: string;
};

export class SkillSourcePolicyError extends Error {
  override readonly name = "SkillSourcePolicyError";
}

export class SkillSourceAdapter {
  constructor(
    private readonly sourceRoot: string,
    private readonly upstreamRevision: string,
    private readonly allowedRelativePaths: ReadonlySet<string>,
    private readonly logger?: LanternLogger,
  ) {}

  async import(relativePath: string): Promise<ImportedSkill> {
    this.logger?.info(
      {
        eventType: "adapter.skill_source.import_started",
        sourcePath: relativePath,
        upstreamRevision: this.upstreamRevision,
      },
      "Skill source import started",
    );
    try {
      return await this.importAllowed(relativePath);
    } catch (error) {
      this.logger?.error(
        {
          err: normalizeError(error),
          eventType: "adapter.skill_source.import_failed",
          sourcePath: relativePath,
          upstreamRevision: this.upstreamRevision,
        },
        "Skill source import failed",
      );
      throw error;
    }
  }

  private async importAllowed(relativePath: string): Promise<ImportedSkill> {
    if (
      isAbsolute(relativePath) ||
      !this.allowedRelativePaths.has(relativePath)
    ) {
      throw new SkillSourcePolicyError(
        `Skill source is not explicitly allowlisted: ${relativePath}`,
      );
    }
    const root = await realpath(this.sourceRoot);
    const candidate = resolve(root, relativePath);
    const resolved = await realpath(candidate);
    const withinRoot = relative(root, resolved);
    if (withinRoot.startsWith("..") || isAbsolute(withinRoot)) {
      throw new SkillSourcePolicyError(
        "Skill source escapes its submodule root",
      );
    }
    const metadata = await lstat(candidate);
    if (metadata.isSymbolicLink() || !metadata.isFile()) {
      throw new SkillSourcePolicyError("Skill source must be a regular file");
    }
    if (metadata.size > 1_000_000) {
      throw new SkillSourcePolicyError("Skill source exceeds the 1 MB limit");
    }
    const content = await readFile(candidate, "utf8");
    const imported = {
      sourcePath: relativePath,
      content,
      contentSha256: createHash("sha256").update(content).digest("hex"),
      upstreamRevision: this.upstreamRevision,
    };
    this.logger?.info(
      {
        eventType: "adapter.skill_source.import_completed",
        sourcePath: relativePath,
        upstreamRevision: this.upstreamRevision,
        contentSha256: imported.contentSha256,
        bytes: metadata.size,
      },
      "Skill source import completed",
    );
    return imported;
  }
}
