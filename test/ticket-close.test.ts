import { afterEach, describe, expect, it, vi } from "vitest";
import { Bot } from "../src/bot";
import { Database } from "../src/db";

function setup() {
  const calls: any[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
    calls.push({ method: String(url).split('/').pop(), ...JSON.parse(String(init.body)) });
    return Response.json({ ok: true, result: { message_id: 99 } });
  }));
  const bot: any = new Bot({ DB: {}, TELEGRAM_TOKEN: "x", ADMIN_IDS: "42" } as any);
  bot.db = { closeTicket: vi.fn().mockResolvedValue({ meta: { changes: 1 } }), state: vi.fn().mockResolvedValue(null), clearState: vi.fn(), setState: vi.fn(), tickets: vi.fn().mockResolvedValue([]) };
  const press = (data: string, uid = 42, messageText = "notification") => bot.update({ update_id: 1, callback_query: { id: "cb", from: { id: uid }, data, message: { message_id: 10, chat: { id: uid }, text: messageText } } });
  return { bot, calls, press };
}
afterEach(() => vi.unstubAllGlobals());

describe("закрытие заявок без уведомления", () => {
  it("администратор закрывает заявку, не отправляя ничего пользователю", async () => {
    const { bot, calls, press } = setup();
    await press("ticket:close:9");
    expect(bot.db.closeTicket).toHaveBeenCalledWith(9);
    expect(calls.filter(x => x.method === "sendMessage").map(x => x.chat_id)).toEqual([42]);
    expect(calls.find(x => x.method === "sendMessage").text).toContain("без уведомления");
  });
  it("повторное закрытие и отсутствующая заявка не выдаются за успех", async () => {
    const { bot, calls, press } = setup(); bot.db.closeTicket.mockResolvedValue({ meta: { changes: 0 } });
    await press("ticket:close:9");
    expect(calls.find(x => x.method === "sendMessage").text).toContain("уже закрыта или не найдена");
  });
  it("не администратор и некорректный номер не меняют заявку", async () => {
    const { bot, press } = setup();
    await press("ticket:close:9", 7); await press("ticket:close:0"); await press("ticket:close:9x");
    expect(bot.db.closeTicket).not.toHaveBeenCalled();
  });
  it("SQL закрывает только открытые заявки и не записывает ответ", async () => {
    const run = vi.fn().mockResolvedValue({ meta: { changes: 1 } });
    const bind = vi.fn().mockReturnValue({ run });
    const prepare = vi.fn().mockReturnValue({ bind });
    await new Database({ DB: { prepare } } as any).closeTicket(9);
    expect(prepare.mock.calls[0][0]).toMatch(/status='closed'.*WHERE id=\? AND status='open'/);
    expect(bind.mock.calls[0][1]).toBe(9);
  });
  it("список заявок содержит кнопку закрытия каждой заявки", async () => {
    const { bot, calls, press } = setup();
    bot.db.tickets.mockResolvedValue([{ id: 9, message: "hello", created_at: "2026-01-01", username: "test" }]);
    await press("adm:tickets");
    const msg = calls.find(x => x.method === "sendMessage");
    expect(JSON.stringify(msg.reply_markup)).toContain("ticket:close:9");
  });
});
