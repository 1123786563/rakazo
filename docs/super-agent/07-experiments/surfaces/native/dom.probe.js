import {render} from "@testing-library/react-native";
import {Button} from "@astryxdesign/core/Button";

test("确认 Web 按钮输出的宿主类型和事件",async () => {
  const tree=await render(<Button label="允许保存" onClick={()=>{}}/>);
  const nodes=[];
  function collect(value) {
    if(!value || typeof value==="string")return;
    if(Array.isArray(value)){value.forEach(collect);return}
    nodes.push({type:value.type,events:Object.keys(value.props).filter(k=>/^on(Click|Press)/.test(k))});
    collect(value.children);
  }
  collect(tree.toJSON());
  console.log(JSON.stringify(nodes));
  expect(nodes.some(item=>item.type==="button" && item.events.includes("onClick"))).toBe(true);
  expect(nodes.some(item=>item.events.includes("onPress"))).toBe(false);
});
