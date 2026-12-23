// Точка входа: включает кэш скомпилированного кода, чтобы со второго запуска программа стартовала быстрее
import module from "node:module";
import path from "node:path";
import { app } from "electron";

try {
    module.enableCompileCache?.(path.join(app.getPath("userData"), "code-cache"));
} catch {
    // кэш — только ускорение, без него всё работает
}
await import("./main.mjs");
