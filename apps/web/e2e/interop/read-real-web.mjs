// Pass the printed expression to the T3 Code browser in the dedicated QA tab.
function readChat() {
  if (location.origin !== "http://127.0.0.1:5195") throw new Error("Unexpected Web origin");
  const composer = document.querySelector('textarea[name="chat-message"]');
  const transcript = document.querySelector('[data-testid="transcript"]');
  if (!composer || !transcript) throw new Error("Open the QA chat before reading");
  const messages = Array.from(transcript.querySelectorAll("[data-message-id]"), (row, index) => {
    const user = row.querySelector('[data-testid="message-user-bubble"]');
    const bot = row.querySelector('[data-testid="message-bot-bubble"]');
    // The initial assistant question may be rendered as an interactive card.
    const card =
      index === 0 && !user && !bot && row.firstElementChild?.classList.contains("justify-start");
    if (Boolean(user) === Boolean(bot || card)) throw new Error("Ambiguous message role");
    return {
      id: row.dataset.messageId,
      index,
      role: user ? "user" : "assistant",
      text: (user || bot || row).innerText.trim(),
    };
  });
  return { messages, draftEmpty: composer.value === "" };
}

console.log(`(${readChat.toString()})()`);
