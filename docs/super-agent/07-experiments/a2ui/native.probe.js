import { fireEvent, render, screen } from "@testing-library/react-native";
import { Pressable, Text, View } from "react-native";
import fixture from "./mobile.json";
import { reader } from "./profile.mjs";

// Render only the graph already admitted by the shared profile.
function NativeSurface({ current, onAnswer }) {
  if (!current) return null;
  const nodes = new Map(current.ops[1].updateComponents.components.map((n) => [n.id, n]));
  function item(id) {
    const node = nodes.get(id);
    if (node.component === "Text") return <Text key={id}>{node.text}</Text>;
    if (node.component === "Column") return <View key={id}>{node.children.map(item)}</View>;
    return (
      <Pressable
        key={id}
        accessibilityRole="button"
        accessibilityLabel={nodes.get(node.child).text}
        onPress={() =>
          onAnswer({
            surfaceId: current.target.surfaceId,
            sourceComponentId: id,
            name: node.action.event.name,
          })
        }
      >
        {item(node.child)}
      </Pressable>
    );
  }
  return item("root");
}
test("进度恢复后使用原生选择，撤权移除原生控件", async () => {
  const s = reader(),
    chosen = [];
  const { start, next, sections, activities, restored } = fixture;
  const view = () => <NativeSurface current={s.peek()} onAnswer={(x) => chosen.push(x)} />;
  expect(s.apply(activities[1], next, sections)).toBe("reload");
  expect(s.apply(activities[0], start, sections)).toBe("accepted");
  await render(view());
  expect(screen.getByText("已核对 1 / 3 份资料")).toBeTruthy();
  expect(s.apply(activities[1], next, sections)).toBe("accepted");
  expect(s.apply(activities[1], next, sections)).toBe("duplicate");
  await screen.rerender(view());
  expect(screen.getAllByText("已核对 2 / 3 份资料")).toHaveLength(1);
  s.clear();
  expect(s.apply(restored, next, sections)).toBe("accepted");
  await screen.rerender(view());
  await fireEvent.press(screen.getByRole("button", { name: "摘要" }));
  expect(chosen).toEqual([
    { surfaceId: next.target.surfaceId, sourceComponentId: "brief", name: "chooseFormat" },
  ]);
  expect(s.apply(restored, { ...next, visible: false }, sections)).toBe("reload");
  await screen.rerender(view());
  expect(screen.queryAllByRole("button")).toHaveLength(0);
});
