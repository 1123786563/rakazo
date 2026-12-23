"""One prompt per assigned role, also embedded in the offline and live boards."""
from pathlib import Path

ROLES = {
    'D01': ('system',
        '维护共享命令、事件、计划图和快照契约。区分任务版本、计划代数与线程游标，对旧客户端保留兼容读取。',
        '拒绝环、重复步骤键、跨线程游标及缺少效果引用的批准。未授权事件不能进入客户端快照。',
        '向 D02、D04、D05 提供正常和拒绝样例，向 D08、D10 明确字段含义。不要替其他组接数据库或渲染页面。'),
    'D02': ('data',
        '维护 Prisma 增量模型、根任务绑定、租约、去重、恢复和投递事务。沿用 Task、Run、Attempt、ExternalEffect，保持旧代码可读。',
        '同一申请并发到达只允许一次写入。旧 leaseFence、过期审批和跨成员读取必须拒绝。外部写结果未知先对账。',
        '和 D04 核对步骤绑定落在同一事务，交给 D05 可见水位。数据库操作只用隔离库，迁移先经负责人复核，禁止改历史迁移。'),
    'D03': ('system',
        '保持普通回答走已有 Pi 回合，仅复杂任务按能力调用 Mastra 1.91.0 生成候选计划。用共享连接选择模型，控制预算、取消和来源引用。',
        '不得重复调用规划模型。截断输出不执行，超过一次修复转追问；无权限的工具、记忆和文件不能进入上下文。',
        '向 D04 交付有序的候选步骤和错误分类，向 D07 核对允许工具。分开记录固定模型与真实模型结果。'),
    'D04': ('always-on',
        '负责监督者、依赖就绪判定、helper 委派、汇总、取消和局部恢复。先复用已有 startBackgroundHelper 与 returnHelperOutcome。',
        'A、B 可并行，C 必须等待两者。重复或迟到回执不触发第二份汇总。子助手禁止递归扩权，已成功的外部动作不能因重规划重做。',
        '接 D03 计划和 D02 事务接口，把进度交给 D05。用三份材料、单项超时和取消后迟到结果核对轨迹。'),
    'D05': ('system',
        '负责线程 API、AG-UI 事件映射、审批命令、断线补读和提交后通知。快照与 through 同事务读取，客户端只收无内容信号。',
        '重复帧不得重复显示；丢帧先补读。两端同时批准只能有一个有效决定。隐藏线程、参数和栈信息不得通过投影泄漏。',
        '给 D08、D10 同一份可重放样例，与 D02 确认水位和版本冲突处理。不得增加客户端轮询。'),
    'D06': ('platforms',
        '为 CubeSandbox 对接已有 RemoteDesktopSdk，分别验证模板、连接、截图、键鼠、文件、暂停和资源回收。未配置时保持关闭。',
        '用户接管后旧租约不能继续输入，重复释放不误杀别的实例。基础 E2B 单测不证明带 GUI 的 KVM 实例可用。',
        '仅用已授权的隔离测试主机和无敏感数据样例，向 D09、D10 交付真实支持的能力矩阵。缺目标主机就记录阻塞。'),
    'D07': ('platforms',
        '负责 Open Connector 自托管适配、动作输入、连接别名、范围过滤、撤销和外部回执。凭据由服务端管理，动作通过既有审批规则。',
        '撤权后调用次数应为零。动作目标或输入变化必须重新确认，未知写结果不得自动重发。只使用测试账号。',
        '给 D03 工具声明、D05 安全事件字段和 D09 连接状态。对照授权成功、过期、拒绝和对账记录。'),
    'D08': ('platforms',
        '负责 Web 聊天列和 assistant-ui 受控 Runtime。复用共享消息语义，处理增量、回执、步骤、工具、审批和成果。',
        '官方转换器往返可能丢图片，按原始序位保留附件引用。重连不重复消息，切换空间后旧流不可写入。',
        '消费 D05 的快照和事件，向 D09 暴露打开侧栏的意图。用 ui-design 核查窄宽屏、键盘和异常态，避免改动全局导航。'),
    'D09': ('platforms',
        '负责 Astryx、StyleX 工作台与 Electron 目录授权。使用 ui-design 和 astryx，复用聊天列，按需展现事项、资料、自动化与侧窗。',
        '关闭面板不能取消任务。目录撤销、链接越界或设备离线后禁止写入，不能把宿主绝对路径或主进程权限交给渲染层。',
        '接 D06 控制权、D07 连接与 D08 预览事件。隔离测试目录验证，记录窄屏与桌面行为，不接管聊天 Runtime。'),
    'D10': ('platforms',
        '负责 Expo 原生会话、进度、审批、通知和成果导航。共享 D05 的事件契约，用原生 Alert、菜单与导航，手机屏幕预览只读。',
        '两端审批冲突后回读，不能重放批准。切账号后旧通知不导航，后台释放订阅，恢复前台只补读一次。',
        '向 D05 反馈跨端时序，和 D08 对照同一任务与附件。区分 iOS、Android、模拟器和真机证据，缺真机时不声称验证了推送。'),
}

def generate(rows, details):
    folder=Path(__file__).resolve().parent
    template=(folder/'prompt.txt').read_text()
    assert set(ROLES)=={r['owner'] for r in rows}
    result={}
    for owner,(doc,mission,boundary,handoff) in ROLES.items():
        first=min((r for r in rows if r['owner']==owner),key=lambda r:r['start'])
        assert not first['depends']
        text=template.format(**first,first=first['id'],anchor=details[first['id']]['anchor'],
                             doc=doc,mission=mission,boundary=boundary,handoff=handoff)
        (folder/(owner+'.txt')).write_text(text)
        result[owner]=text
    return result
