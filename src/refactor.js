      : new Set(
          changedFiles.map((filePath) => normalizeRelativePath(filePath)),
        );
    left.filePath < right.filePath
      ? -1
      : left.filePath > right.filePath
        ? 1
        : 0,
    throw new Error(
      "Project refactoring plan is invalid or has been modified.",
    );
          rollbackErrors.push(`${item.relativePath}: ${rollbackError.message}`);
          plan.files.find((file) => file.filePath === item.relativePath)
            .fixCount,
