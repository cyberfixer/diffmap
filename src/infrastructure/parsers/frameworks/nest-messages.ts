import { Node, SyntaxKind, type CallExpression } from "ts-morph";
import type { StringValues } from "./strings.js";
import { unwrap, type TsFiles } from "./ts-files.js";

/**
 * The ways Nest reaches a method by a name instead of a call: which decorator marks the handler,
 * and which object sends to it (named by the type the sender's file gives it).
 */
export const CHANNELS = [
  // A microservice: `client.send({ cmd: 'sum' }, data)` -> `@MessagePattern({ cmd: 'sum' })`
  { decorator: "MessagePattern", via: "message", verbs: ["send"], sender: /^Client(Proxy|Kafka|Grpc|RMQ|Redis|Nats|Mqtt|TCP)$/ },
  // `client.emit('user_created', data)` -> `@EventPattern('user_created')`
  { decorator: "EventPattern", via: "event", verbs: ["emit"], sender: /^Client(Proxy|Kafka|Grpc|RMQ|Redis|Nats|Mqtt|TCP)$/ },
  // In-process events: `eventEmitter.emit('order.created', e)` -> `@OnEvent('order.created')`
  { decorator: "OnEvent", via: "event", verbs: ["emit", "emitAsync"], sender: /^EventEmitter2$/ },
  // A web socket client: `socket.emit('chat', text)` -> `@SubscribeMessage('chat')` of a gateway
  { decorator: "SubscribeMessage", via: "message", verbs: ["emit"], sender: /^Socket$/ },
] as const;

export type Channel = (typeof CHANNELS)[number];

/** A method that handles a message or event by its name. */
export interface Handler {
  id: string;
  channel: Channel;
  key: string;
}

/** A message or event sent by its name. */
export interface Sent {
  call: CallExpression;
  channel: Channel;
  key: string;
}

/**
 * The name a pattern is written with, the same way on both sides: a string, or an object
 * pattern (`{ cmd: 'sum' }`) as its keys in order; constants and enum members are followed.
 * Null when it is not sure.
 */
export function patternKey(node: Node, strings: StringValues, depth = 0): string | null {
  const e = unwrap(node);
  if (depth > 4) return null;
  if (Node.isObjectLiteralExpression(e)) {
    const parts: [string, string][] = [];
    for (const p of e.getProperties()) {
      if (!Node.isPropertyAssignment(p)) return null;
      const v = patternKey(p.getInitializerOrThrow(), strings, depth + 1);
      if (v === null) return null;
      parts.push([p.getName().replace(/^["']|["']$/g, ""), v]);
    }
    return "{" + parts.sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${k}:${v}`).join(",") + "}";
  }
  const text = strings.strings(e);
  if (text?.length === 1) return JSON.stringify(text[0]);
  if (text) return null;
  // A constant holding an object pattern: `export const sumCommand = { cmd: 'sum' }`
  if (Node.isIdentifier(e) || Node.isPropertyAccessExpression(e)) {
    const keys = new Set(strings.definitions(e).map((d) => patternKey(d, strings, depth + 1)));
    if (keys.size === 1) return [...keys][0];
  }
  return null;
}

/** Every handler of these files, in `wanted` only when given. */
export function readHandlers(files: TsFiles, strings: StringValues, paths: string[], wanted?: Set<string>): Handler[] {
  const out: Handler[] = [];
  for (const path of paths) {
    for (const m of files.file(path)?.getDescendantsOfKind(SyntaxKind.MethodDeclaration) ?? []) {
      const id = files.idOf.get(m);
      if (!id || (wanted && !wanted.has(id))) continue;
      for (const deco of m.getDecorators()) {
        const channel = CHANNELS.find((c) => c.decorator === deco.getName());
        const arg = deco.getArguments()[0];
        if (!channel || !arg) continue;
        // `@OnEvent(['a', 'b'])` and `@MessagePattern` arrays: each name
        const a = unwrap(arg);
        for (const el of Node.isArrayLiteralExpression(a) && channel.decorator === "OnEvent" ? a.getElements() : [a]) {
          const key = patternKey(el, strings);
          if (key) out.push({ id, channel, key });
        }
      }
    }
  }
  return out;
}

export const HANDLER_FILES = /@(MessagePattern|EventPattern|OnEvent|SubscribeMessage)\s*\(/;

/** The names a file gives each kind of sender: `client: ClientProxy`, `inject(EventEmitter2)`, `socket = io(...)`. */
function senderNames(source: string): Map<string, string> {
  const names = new Map<string, string>(); // name -> type
  for (const m of source.matchAll(/(\w+)\s*[?!]?\s*:\s*(\w+)\b/g)) names.set(m[1], m[2]);
  for (const m of source.matchAll(/(\w+)\s*=\s*inject\(\s*(\w+)\s*\)/g)) names.set(m[1], m[2]);
  for (const m of source.matchAll(/(\w+)\s*=\s*ClientProxyFactory\s*\.\s*create\s*\(/g)) names.set(m[1], "ClientProxy");
  if (/from\s+["']socket\.io-client["']/.test(source)) for (const m of source.matchAll(/(\w+)\s*=\s*io\s*\(/g)) names.set(m[1], "Socket");
  return names;
}

/** Every message or event the code sends with a name it can read. */
export function readSent(files: TsFiles, strings: StringValues): Sent[] {
  const out: Sent[] = [];
  for (const path of files.matching(/\.\s*(send|emit|emitAsync)\s*\(/)) {
    const source = files.sources.get(path) ?? "";
    // A gateway's own `client.emit('x')` goes to the browser, not to a handler.
    if (/@WebSocketGateway\s*\(/.test(source)) continue;
    const names = senderNames(source);
    if (![...names.values()].some((t) => CHANNELS.some((c) => c.sender.test(t)))) continue;
    for (const call of files.file(path)?.getDescendantsOfKind(SyntaxKind.CallExpression) ?? []) {
      const callee = call.getExpression();
      const arg = call.getArguments()[0];
      if (!Node.isPropertyAccessExpression(callee) || !arg) continue;
      const recv = unwrap(callee.getExpression());
      const recvName = Node.isPropertyAccessExpression(recv) ? recv.getName() : Node.isIdentifier(recv) ? recv.getText() : null;
      const type = recvName ? names.get(recvName) : undefined;
      if (!type) continue;
      const channels = CHANNELS.filter((c) => c.sender.test(type) && (c.verbs as readonly string[]).includes(callee.getName()));
      if (!channels.length) continue;
      const key = patternKey(arg, strings);
      if (key) for (const channel of channels) out.push({ call, channel, key });
    }
  }
  return out;
}

/**
 * Whether a handler's name takes what was sent: the same, or for `@OnEvent` a wildcard of
 * EventEmitter2 (`order.*` one part, `order.**` any number).
 */
export function takes(handler: Handler, sent: Sent): boolean {
  if (handler.channel !== sent.channel) return false;
  if (handler.key === sent.key) return true;
  if (handler.channel.decorator !== "OnEvent" || !handler.key.includes("*") || !handler.key.startsWith('"') || !sent.key.startsWith('"')) return false;
  const want = (JSON.parse(handler.key) as string).split(".");
  const got = (JSON.parse(sent.key) as string).split(".");
  const fits = (i: number, j: number): boolean => {
    if (i === want.length) return j === got.length;
    if (want[i] === "**") return [...Array(got.length - j + 1).keys()].some((k) => fits(i + 1, j + k));
    return j < got.length && (want[i] === "*" || want[i] === got[j]) && fits(i + 1, j + 1);
  };
  return fits(0, 0);
}
