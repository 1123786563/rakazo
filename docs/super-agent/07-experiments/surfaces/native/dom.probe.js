import { Button } from "@astryxdesign/core/Button";
import { render } from "@testing-library/react-native";

test("没有浏览器 document 时，Astryx 的 Web 按钮不能挂载", async () => {
  expect(typeof document).toBe("undefined");
  await expect(render(<Button label="允许保存" onClick={() => {}} />)).rejects.toThrow(
    /document is not defined/,
  );
});
