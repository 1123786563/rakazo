import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { useEffect, useState } from "react";
import { Alert, Button, Text, View } from "react-native";

const api = async (name, body) => {
  const response = await globalThis.labFetch(
    process.env.LAB_ORIGIN + name,
    body
      ? {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        }
      : {},
  );
  if (!response.ok) throw Error(String(response.status));
  return response.json();
};
function Approval() {
  const [task, setTask] = useState(null);
  useEffect(() => {
    api("view").then(setTask);
  }, []);
  if (!task) return <Text>正在打开会话…</Text>;
  async function answer(choice) {
    await api("answer", { ref: task.ref, answer: choice });
    setTask(await api("view"));
  }
  return (
    <View>
      <Text>{task.question}</Text>
      <Text>{task.status}</Text>
      {task.ref ? (
        <Button
          title="查看备注请求"
          onPress={() =>
            Alert.alert("在演练客户记录中添加备注？", "示例面包店 · 三份测试材料已核对", [
              { text: "拒绝", onPress: () => answer("deny") },
              { text: "允许添加", onPress: () => answer("allow") },
            ])
          }
        />
      ) : null}
    </View>
  );
}
test("新登录的手机组件只能回答正在等待的请求", async () => {
  const spy = jest.spyOn(Alert, "alert").mockImplementation(() => {});
  try {
    await render(<Approval />);
    await screen.findByText("两组资料已核对，等待你确认备注。", {}, { timeout: 15000 });
    expect(screen.getByText(/请比较甲、乙、丙/)).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "查看备注请求" }));
    const [title, detail, buttons] = spy.mock.calls.at(-1);
    expect(title).toContain("添加备注");
    expect(detail).toContain("示例面包店");
    const allow = process.env.LAB_ACTION === "allow";
    await act(async () => {
      await buttons.find((b) => b.text === (allow ? "允许添加" : "拒绝")).onPress();
    });
    expect(screen.queryByRole("button")).toBeNull();
    expect(
      screen.getByText(allow ? "报告已交付，已添加备注。" : "报告已交付，未添加备注。"),
    ).toBeTruthy();
    console.log("MOBILE_APPROVAL_OBSERVED");
  } finally {
    spy.mockRestore();
  }
});
