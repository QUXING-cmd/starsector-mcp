import { crc32, deflateRawSync } from 'node:zlib';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Minimal, deterministic ZIP writer for stored/deflated in-memory fixtures.
// Explicit headers let tests simulate incorrect lengths and duplicate names.
export function zip(entries) {
  const locals = [],
    central = [];
  let offset = 0;
  for (const { path, content = '', stored = false, size, crc } of entries) {
    const raw = Buffer.from(content),
      data = stored ? raw : deflateRawSync(raw);
    const name = Buffer.from(path);
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(0x800, 6);
    header.writeUInt16LE(stored ? 0 : 8, 8);
    header.writeUInt32LE(crc ?? crc32(raw), 14);
    header.writeUInt32LE(data.length, 18);
    header.writeUInt32LE(size ?? raw.length, 22);
    header.writeUInt16LE(name.length, 26);
    locals.push(header, name, data);
    const record = Buffer.alloc(46);
    record.writeUInt32LE(0x02014b50);
    record.writeUInt16LE(20, 4);
    header.copy(record, 6, 4, 30);
    record.writeUInt32LE(offset, 42);
    central.push(record, name);
    offset += header.length + name.length + data.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(Buffer.concat(central).length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, ...central, end]);
}

export const example = {
  path: 'demo/Engine.java',
  content: `package demo;
import java.util.List;
import java.util.Map;
/** 引擎 🎆 */
public class Engine<T extends List<String>> extends Base<T> implements Tick, Link {
  public static final String NAME = "abc", KEY = "def";
  public Engine(String... options) {}
  /** 获取倍率。 */
  @Deprecated
  public <R extends Number> List<R[]> getTimeMult(@Named("hi") final Map<String, List<? extends R>> table, int ids[], R... rest) throws Exception {
    return null;
  }
  public long getTimeMult() {return 1;}
  public interface Nested extends Tick, Link {
    void emit(String id);
    void emit(String id, float power);
  }
  enum Flag {ALPHA, BETA; int value;}
  @interface Marker { String key(); }
  void run() {
    // emit("not a call");
    String fake = "emit()";
    x.emit("ping", f(1,2));
    Runnable a = new Runnable() {public void ghost() {}};
  }
}`.replaceAll('\n', '\r\n'),
};
export function setup(entries = [example]) {
  const dir = mkdtempSync(join(tmpdir(), 'M2 中文 '));
  mkdirSync(join(dir, 'starsector-core'));
  mkdirSync(join(dir, 'mod', 'src'), { recursive: true });
  const archive = join(dir, 'starsector-core', 'starfarer.api.zip');
  const config = join(dir, 'config.json');
  const project = join(dir, 'mod', 'src', 'Ship.java');
  writeFileSync(archive, zip(entries));
  writeFileSync(project, 'package mod; class Ship { void fly() { engine.emit("go"); } }');
  writeFileSync(
    config,
    JSON.stringify({ gameRoot: '.', projects: [{ key: 'alpha', root: 'mod', javaRoots: ['src'] }] }),
  );
  return { dir, config, archive, project };
}
