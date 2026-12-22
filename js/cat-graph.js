/**
 * 动作图谱。
 * tentative 为 true 的转移是暂定，等 Fable 看，不是已经定下的规则。
 * play 为 false 的只留在图谱里，场景不播。
 */

export const FADE_MS = 280;

/**
 * rolePx 是原图上的两眼中心距，用来对齐角色比例，不用画布宽高。
 * 同一姿势的各帧共用一个数，避免换帧时大小跳动。
 * 睡觉闭着眼，按母鸡蹲的耳朵高度折成同等两眼间距。
 * scaleFrom 只表示跟另一个姿势用同一个数。现在只有眨眼跟坐着。
 */

/** 这些时长都是暂定，等 Fable 看。 */
export const TENTATIVE_TIMING = {
    pauseAfterReachMs: 800,
    sitToLoafMs: 10000,
    loafToSleepMs: 10000,
    sleepStirMinMs: 16000,
    sleepStirMaxMs: 28000,
    glassHoldMs: 1200,
};

const walk6 = (i) => `cat-img/walk6-${i}.png`;

export const CAT_GRAPH = {
    nodes: [
        {
            id: 'outside',
            name: '画面外',
            frames: [],
            asset: '已有',
            note: '不画猫',
        },
        {
            id: 'walk',
            name: '行走',
            frames: [1, 2, 3, 4, 5, 6].map((i) => ({ url: walk6(i) })),
            rolePx: 99.7,
            asset: '已有',
            note: 'walk6 是侧面，两眼间距比正面短。rolePx 按行走身高对齐坐姿，避免走进画面时明显更大。六帧共用',
        },
        {
            id: 'leave',
            name: '离开',
            frames: [1, 2, 3, 4, 5, 6].map((i) => ({ url: walk6(i) })),
            scaleFrom: 'walk',
            asset: '已有',
            note: '仍用朝右的行走帧，从当前位置走到画面右侧外面。不水平翻转',
        },
        {
            id: 'stand',
            name: '树下站立',
            frames: [{ url: 'cat-img/reach-0.png' }],
            rolePx: 58.2,
            asset: '已有',
            note: 'reach-0，低位站着，右爪没有举到最高',
        },
        {
            id: 'reach',
            name: '摸高',
            frames: [
                { url: 'cat-img/reach-0.png' },
                { url: 'cat-img/reach-mid.png' },
                { url: 'cat-img/reach-1.png' },
            ],
            rolePx: 58.2,
            asset: '已有',
            note: '嘴边帧未确认，不用。沿用猫页节奏：连续够三次，第三次最慢',
        },
        {
            id: 'sit',
            name: '坐着',
            frames: [{ url: 'cat-img/default.png' }],
            rolePx: 127.7,
            asset: '已有',
            note: 'default.png。轻轻呼吸',
        },
        {
            id: 'loaf',
            name: '母鸡蹲',
            frames: [{ url: 'cat-img/loaf.png' }],
            rolePx: 172.6,
            asset: '已有',
            note: 'loaf.png',
        },
        {
            id: 'sleep',
            name: '蜷缩睡觉',
            frames: [{ url: 'cat-img/sleep.png' }],
            rolePx: 159,
            asset: '已有',
            note: 'sleep.png。闭眼，按母鸡蹲耳朵高度折成两眼间距',
        },
        {
            id: 'wake',
            name: '醒来',
            frames: [],
            asset: '没有单独的图',
            note: '从睡觉渐变到坐着。睡眼惺忪、哈欠、翻身、噩梦蹬腿都还没有图',
        },
        {
            id: 'groom',
            name: '舔毛',
            frames: [],
            asset: '缺素材',
            note: '没有舔毛图。不播放，不用别的图冒充',
        },
        {
            id: 'blink',
            name: '双眼眨眼',
            frames: [
                { url: 'cat-img/greet-start-low.png', ms: 100 },
                { url: 'cat-img/greet-double-smalllift.png', ms: 280 },
                { url: 'cat-img/greet-open-smalllift.png', ms: 140 },
                { url: 'cat-img/greet-start-low.png', ms: 180 },
            ],
            scaleFrom: 'sit',
            asset: '已有',
            note: '猫页双眼眨眼的一段，大约 0.7 秒。换帧不叠半透明',
        },
        {
            id: 'glass',
            name: '扶玻璃',
            frames: [{ url: 'cat-img/glass-press.png' }],
            rolePx: 108.9,
            asset: '已有',
            note: 'glass-press.png。不重画更高的爪子',
        },
    ],
    edges: [
        {
            id: 'summon',
            from: 'outside',
            to: 'walk',
            trigger: 'doubleTap',
            when: '双击或连续两次轻点',
            tentative: false,
            note: '已有',
        },
        {
            id: 'arrive',
            from: 'walk',
            to: 'stand',
            trigger: 'arrived',
            when: '走到树下',
            tentative: false,
            note: '已有',
        },
        {
            id: 'then-reach',
            from: 'stand',
            to: 'reach',
            trigger: 'thenReach',
            when: '接着',
            tentative: false,
            note: '已有。刚从行走进来才接摸高',
        },
        {
            id: 'reach-done',
            from: 'reach',
            to: 'stand',
            trigger: 'reachFinished',
            when: '够完',
            tentative: true,
            note: '短暂停一下。停在树下，不走回画面外',
        },
        {
            id: 'after-reach-sit',
            from: 'stand',
            to: 'sit',
            trigger: 'pauseAfterReach',
            when: '再',
            tentative: true,
            note: '够完之后的暂停结束，接到坐着',
        },
        {
            id: 'sit-loaf',
            from: 'sit',
            to: 'loaf',
            trigger: 'idleSit',
            when: '一段时间没有互动',
            tentative: true,
            note: '',
        },
        {
            id: 'loaf-sleep',
            from: 'loaf',
            to: 'sleep',
            trigger: 'idleLoaf',
            when: '更久',
            tentative: true,
            note: '',
        },
        {
            id: 'sleep-stir',
            from: 'sleep',
            to: 'sit',
            alt: 'loaf',
            trigger: 'sleptAWhile',
            when: '睡了一阵偶尔起来',
            tentative: true,
            note: '回到坐着或母鸡蹲，然后再睡。不能一直睡下去',
        },
        {
            id: 'sleep-tap',
            from: 'sleep',
            to: 'wake',
            trigger: 'tapOnCat',
            when: '点在猫身上',
            tentative: true,
            note: '',
        },
        {
            id: 'wake-sit',
            from: 'wake',
            to: 'sit',
            trigger: 'wakeDone',
            when: '到',
            tentative: true,
            effect: 'settle',
            note: '没有单独的醒来图，这一步就是睡觉渐变到坐着',
        },
        {
            id: 'sit-groom',
            from: 'sit',
            to: 'groom',
            trigger: 'idleSitExtra',
            when: '再闲一会儿，并且不在睡觉',
            tentative: true,
            play: false,
            note: '缺素材，不播放',
        },
        {
            id: 'tap-blink-sit',
            from: 'sit',
            to: 'blink',
            trigger: 'tapOnCat',
            when: '点在猫身上',
            tentative: true,
            note: '',
        },
        {
            id: 'tap-blink-stand',
            from: 'stand',
            to: 'blink',
            trigger: 'tapOnCat',
            whenPhase: 'afterReach',
            when: '点在猫身上',
            tentative: true,
            note: '只在够完后的暂停里。行走刚到的那一下不接',
        },
        {
            id: 'tap-blink-loaf',
            from: 'loaf',
            to: 'blink',
            trigger: 'tapOnCat',
            when: '点在猫身上',
            tentative: true,
            note: '',
        },
        {
            id: 'swipe-stand',
            from: 'stand',
            to: 'glass',
            trigger: 'swipeOnCat',
            whenPhase: 'afterReach',
            when: '在猫身上滑动',
            tentative: true,
            note: '只在够完后的暂停里。行走和摸高这一段不接，避免打断召唤',
        },
        {
            id: 'swipe-glass',
            from: ['sit', 'loaf', 'sleep'],
            to: 'glass',
            trigger: 'swipeOnCat',
            when: '在猫身上滑动',
            tentative: true,
            note: '行走和摸高这一段不接，避免打断召唤',
        },
        {
            id: 'blink-back',
            from: 'blink',
            to: 'return',
            trigger: 'clipDone',
            when: '眨眼播完',
            tentative: true,
            note: '回到点之前的姿势',
        },
        {
            id: 'glass-back',
            from: 'glass',
            to: 'return',
            trigger: 'clipDone',
            when: '扶玻璃停一会儿',
            tentative: true,
            note: '回到滑动前的姿势',
        },
        {
            id: 'empty-drag',
            from: 'present',
            to: 'present',
            trigger: 'dragEmpty',
            when: '空白处按住拖动',
            tentative: false,
            effect: 'keep',
            note: '猫在场时空白处拖动不再转树。拖过的不算点击，也不算双击',
        },
        {
            id: 'dismiss',
            from: 'present',
            to: 'leave',
            trigger: 'doubleTap',
            when: '猫已经在场时再双击',
            tentative: false,
            note: '猫离开画面。离开后才能再操控圣诞树',
        },
        {
            id: 'leave-done',
            from: 'leave',
            to: 'outside',
            trigger: 'left',
            when: '走出画面右侧',
            tentative: false,
            note: '回到画面外。这时双击会再把猫叫回来',
        },
        {
            id: 'gaze',
            from: 'present',
            to: 'present',
            trigger: 'pointerMove',
            when: '手指或鼠标在移动、但没有按住拖',
            tentative: true,
            note: '已接上。目光缓慢看向这个位置。暂定，等 Fable 看。看向摄像头留给下一包',
        },
    ],
};

const nodeMap = new Map(CAT_GRAPH.nodes.map((node) => [node.id, node]));

export function nodeById(id) {
    return nodeMap.get(id) || null;
}

function specificity(edge, nodeId) {
    if (edge.from === nodeId) return 3;
    if (Array.isArray(edge.from) && edge.from.includes(nodeId)) return 2;
    if (edge.from === 'present' && nodeId !== 'outside' && nodeId !== 'leave') return 1;
    return -1;
}

export function pickEdge(nodeId, trigger, phase) {
    let best = null;
    let bestScore = -1;
    for (const edge of CAT_GRAPH.edges) {
        if (edge.play === false) continue;
        if (edge.trigger !== trigger) continue;
        if (edge.whenPhase && edge.whenPhase !== phase) continue;
        const score = specificity(edge, nodeId);
        if (score > bestScore) {
            best = edge;
            bestScore = score;
        }
    }
    return best;
}
