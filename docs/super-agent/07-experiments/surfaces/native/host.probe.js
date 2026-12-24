import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { Alert } from "react-native";
import { Conversation } from "./index";

test("在原生组件树查看进度、报告和审批结果", async () => {
  globalThis.fetch = globalThis.labFetch;
  const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
  try {
    await render(<Conversation origin={process.env.LAB_ORIGIN} />);
    await screen.findByText("个人助手", {}, { timeout: 10000 });
    const press = async (label) => fireEvent.press(screen.getByRole("button", { name: label }));
    await press("查看进度");
    expect(screen.getByText(/逐项核对/)).toBeTruthy();
    await press("查看报告");
    for (const item of ["新增离线阅读", "支持批量导出", "增加共享审批"]) {
      expect(screen.getByText(item)).toBeTruthy();
    }
    await press("返回会话");
    expect(screen.getByText(/逐项核对/)).toBeTruthy();
    await press("确认是否保存到个人资料库");
    const [title, scope, buttons] = alert.mock.calls.at(-1);
    expect(title).toBe("保存到个人资料库？");
    expect(scope).toMatch(/第 1 版，仅自己可见/);
    const choice = process.env.LAB_CHOICE;
    const decision = buttons.find((b) => b.text === choice);
    await act(async () => {
      await decision.onPress();
    });
    const final =
      choice === "允许保存"
        ? "已保存到个人资料库，仅自己可见。"
        : "已拒绝保存。报告仍可在会话中查看。";
    await screen.findByText(final, {}, { timeout: 10000 });
    expect(screen.queryByText("确认是否保存到个人资料库")).toBeNull();
    console.log(JSON.stringify({ title, scope, choice, final }));
  } finally {
    alert.mockRestore();
  }
});
