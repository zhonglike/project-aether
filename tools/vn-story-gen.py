#!/usr/bin/env python3
"""Generate 《潮汐信 Letters of the Tide》 story.json + locale tables.

Authoring format: scenes as tuples so zh/en text and keys can never drift.
Output: samples/vn-letters-of-the-tide/{story.json, locales/zh-CN.json,
locales/en.json}. Voice refs point at voice/<scene>-<i>-<locale>.ogg files
produced by tools/vn-voice-gen.py.
"""
import json, os

ROOT = os.path.join(os.path.dirname(__file__), '..', 'samples', 'vn-letters-of-the-tide')

ZH, EN = {}, {}
def K(key, zh, en):
    ZH[key] = zh; EN[key] = en
    return key

# (speaker, zh, en) | ('@sprites', [(char, expr, pos)...]) | ('@fx', effects) | ('@cg', cgid)
SCENES = []

def scene(sid, bg, bgm, sprites, lines, choices=None, next_=None, ending=None, unlock_cg=None, **kw):
    SCENES.append(dict(id=sid, bg=bg, bgm=bgm, sprites=sprites, lines=lines,
                       choices=choices, next=next_, ending=ending, unlock_cg=unlock_cg, **kw))

def L(sp, zh, en): return (sp, zh, en)
def SP(*items): return ('@sprites', list(items))
def FX(*effects): return ('@fx', list(effects))
def CG(cgid): return ('@cg', cgid)
def WHEN(cond, group): return ('@when', cond, group)
def ELSE(group): return ('@else', group)
def QUAKE(x, y, ms): return ('@quake', {'x': x, 'y': y, 'durationMs': ms})
def FLASH(color, ms): return ('@flash', {'color': color, 'durationMs': ms})
def LABEL(name): return ('@label', name)
def MACRO(name, args): return ('@macro', name, args)

# ---------- Chapter 1 ----------
scene('ch1_open', 'art/bg-lighthouse-interior.webp', 'tide-day',
      [('linxi', 'normal', 'center')],
      [
        L(None, '临汐镇的[灯塔|dēngtǎ]，是这片海湾最老的一座[灯塔|dēngtǎ]。', 'The [lighthouse|ˈlaɪthaʊs] of Linxi Town is the oldest in this bay.'),
        L(None, '守塔人是我爷爷。他走了以后，这盏灯，就归我管了。', 'My grandfather kept it. After he passed, the light became mine to tend.'),
        L('linxi', '我叫林汐。每天清晨擦透镜，傍晚点灯，半夜巡一圈塔——这是我的日子。', "I'm Lin Xi. Polish the lens at dawn, light the lamp at dusk, walk the tower at midnight — that's my life."),
        L(None, '那天退潮的时候，塔下的信箱里，多了一封信。', 'That day, at low tide, there was a letter in the box below the tower.'),
        L('linxi', '奇怪……邮差明明说过，这周的船班停了，不送信。', "Strange… the postman said the ferry is suspended this week. No mail."),
        L(None, '信封没有寄件人。只有一枚邮戳——', 'No sender on the envelope. Only a postmark —'),
        L('linxi', '邮戳的日期……是明天？', "The postmark date… is tomorrow?"),
        L(None, '[color=#ffd9a0]明天的邮戳[/color]。[shake]提前一天[/shake]，躺在我的信箱里。', "[color=#ffd9a0]Tomorrow's postmark[/color], sitting in my mailbox [shake]a day early[/shake]."),
      ],
      choices=[
          ('vn.tide.c.open_now', '现在就拆开', 'Open it now', 'ch1_open_now', None, [('opened_early', 'set', True)]),
          ('vn.tide.c.wait', '等到明天再拆', 'Wait until tomorrow', 'ch1_wait', None, [('waited', 'set', True)]),
      ], movie={'src': 'movie/op.webm', 'skippable': True}, chapter='vn.tide.ch.1')

scene('ch1_open_now', 'art/bg-lighthouse-interior.webp', 'tide-day',
      [('linxi', 'normal', 'center')],
      [
          L(None, '我撕开了信封。纸很薄，字迹是陌生的钢笔字。', 'I tore it open. Thin paper, unfamiliar fountain-pen handwriting.'),
          L('linxi', '「明天下午三点，码头第三根缆桩的绳子会断。」', '"Tomorrow at three, the rope on the third mooring post at the pier will snap."'),
          L('linxi', '「别让陈屿上那条船。」……这是什么？恶作剧？', '"Don\'t let Chen Yu board that boat." …What is this? A prank?'),
          L(None, '陈屿是我从小一起长大的朋友，在码头修船。明天，他要随船去对岸进货。', 'Chen Yu grew up with me. He repairs boats at the pier. Tomorrow he sails to the far shore for supplies.'),
          L('linxi', '写信的人，怎么会知道陈屿明天上船……', 'How would the writer know Chen Yu sails tomorrow…'),
      ], next_='ch1_letter')

scene('ch1_wait', 'art/bg-lighthouse-interior.webp', 'tide-day',
      [('linxi', 'normal', 'center')],
      [
          L(None, '我把信压在镇纸下面。一整天，它都像一颗小石子，硌在我心里。', 'I slid the letter under the paperweight. All day it sat in my chest like a small stone.'),
          L(None, '第二天清晨，我拆开了它。纸很薄，字迹是陌生的钢笔字。', 'The next morning, I opened it. Thin paper, unfamiliar fountain-pen handwriting.'),
          L('linxi', '「今天下午三点，码头第三根缆桩的绳子会断。」', '"Today at three, the rope on the third mooring post at the pier will snap."'),
          L('linxi', '「别让陈屿上那条船。」……信里说的「明天」，就是今天。', '"Don\'t let Chen Yu board that boat." …The letter\'s "tomorrow" is today.'),
          L(None, '陈屿是我从小一起长大的朋友，在码头修船。今天下午，他要随船去对岸进货。', 'Chen Yu grew up with me. He repairs boats at the pier. This afternoon he sails to the far shore for supplies.'),
      ], next_='ch1_letter')

scene('ch1_letter', 'art/bg-lighthouse-interior.webp', 'tide-day',
      [('linxi', 'normal', 'center')],
      [
          L('linxi', '一根绳子而已。码头的缆绳年年换，断了也不过是船漂一漂……', "It's just a rope. Mooring lines get replaced every year; a snapped one only sets a boat drifting…"),
          L(None, '可信里点名了陈屿。如果绳子在装货的时候断，吊着的货箱会砸下来。', 'But the letter named Chen Yu. If the rope snaps while cargo is hoisted, the crate comes down.'),
          L('linxi', '要不要告诉他？他肯定会笑我，说我守塔守出了幻觉。', "Should I tell him? He'll laugh and say the tower has made me see things."),
          L(None, '窗外，潮水正在退。下午三点，还有六个小时。', 'Outside, the tide is going out. Three o\'clock is six hours away.'),
      ],
      choices=[
          ('vn.tide.c.tell', '去告诉陈屿', 'Go tell Chen Yu', 'ch2_told', None, [('told_chenyu', 'set', True), ('trust', 'add', 1)], 'tell'),
          ('vn.tide.c.secret', '先不说，自己盯着', 'Keep it secret and watch', 'ch2_secret', None, [('told_chenyu', 'set', False)], 'secret'),
      ], chapter='vn.tide.ch.1')

# ---------- Chapter 2 ----------
scene('ch2_told', 'art/bg-harbor-street.webp', 'tide-day',
      [('linxi', 'normal', 'left'), ('chenyu', 'normal', 'right')],
      [
          L(None, '码头街的五金店门口，陈屿正蹲着补渔网。', 'Outside the hardware shop on Harbor Street, Chen Yu was crouched over a fishing net.'),
          L('chenyu', '哟，守塔的。今天怎么下山了？', "Hey, lighthouse keeper. What brings you down the hill?"),
          L('linxi', '陈屿，我说件事，你别笑。', "Chen Yu, I need to tell you something. Don't laugh."),
          L('chenyu', '你先说，我尽量。', "Go on. I'll try."),
          L(None, '我把信递给他。他看完，笑容慢慢收了起来。', 'I handed him the letter. As he read, his smile faded.'),
          L('chenyu', '第三根缆桩……那根绳子是我上个月亲手换的。', 'The third post… I replaced that rope myself last month.'),
          L('linxi', '所以我才来找你。要是真断了——', "That's why I came. If it really snaps—"),
          L('chenyu', '行，我陪你去看。看完没事，你请我吃面；有事，我请你。', "Fine, we'll go look. If it's nothing, you owe me noodles. If it's something, I owe you."),
          SP(('linxi', 'smile', 'left'), ('chenyu', 'normal', 'right')),
          L('linxi', '……你就一点都不觉得奇怪吗？明天的信。', "…You don't find it strange at all? A letter from tomorrow."),
          L('chenyu', '奇怪。但你不会拿这种事开玩笑。走吧。', "I do. But you wouldn't joke about this. Let's go."),
      ], next_='ch2_pier_told')

scene('ch2_secret', 'art/bg-harbor-street.webp', 'tide-day',
      [('linxi', 'normal', 'center')],
      [
          L(None, '我没有去找陈屿。我在码头街的茶摊坐了一上午，远远看着他修船。', "I didn't go to Chen Yu. I sat at a tea stall on Harbor Street all morning, watching him work from afar."),
          L('chenyu', '（远处）三号桩的绳子先别动，下午装货要用！', '(In the distance) Leave the rope on post three — we need it for loading this afternoon!'),
          L(None, '他笑得没心没肺。我捏着信，手心全是汗。', 'He laughed without a care. I held the letter so tight my palm was sweating.'),
          L('linxi', '要是说出来，他一定会笑。……可要是不说，万一呢？', "If I tell him, he'll laugh. …But if I don't, and something happens?"),
          L(None, '下午两点半，我还是走到了码头。', 'At half past two, I walked to the pier anyway.'),
      ], next_='ch2_pier_secret')

scene('ch2_pier_told', 'art/bg-harbor-dusk.webp', 'tide-dusk',
      [('linxi', 'normal', 'left'), ('chenyu', 'normal', 'right')],
      [
          L(None, '第三根缆桩前，陈屿蹲下身，一寸一寸地摸那根绳子。', 'At the third post, Chen Yu crouched and ran his hand along the rope, inch by inch.'),
          L('chenyu', '……林汐，你过来看。', '…Lin Xi. Come look at this.'),
          L(None, '绳子靠水的一面，被礁石磨得只剩几股芯。藏在阴影里，不蹲下来根本看不见。', 'On the water side, the rope was worn to a few core strands by the reef rock — hidden in shadow, invisible unless you crouched.'),
          L('chenyu', '这要是下午吊货的时候受力，必断。吊着的可是两百斤的货箱。', 'Under a two-hundred-jin crate this afternoon, it would have snapped for sure.'),
          L('linxi', '信里说的……是真的。', "The letter… was telling the truth."),
          L('chenyu', '嗯。我欠你一碗面。还有——', 'Yeah. I owe you noodles. And—'),
          SP(('linxi', 'smile', 'left'), ('chenyu', 'normal', 'right')),
          L('chenyu', '谢谢你肯说出来。换个人，怕被笑话，就不说了。', 'Thank you for telling me. Someone else might have stayed quiet, afraid of being laughed at.'),
          L(None, '他换上了新绳子。下午三点，货箱稳稳地吊上了船。', 'He fitted a new rope. At three, the crate rose steady onto the boat.'),
          L(None, '什么都没有发生。而这，正是那封信想要的。', 'Nothing happened. And that is exactly what the letter wanted.'),
      ], next_='ch2_evening', transition={'kind': 'universal', 'rule': 'blinds', 'timeMs': 1400, 'vague': 80},
      particles={'kind': 'petals', 'count': 26, 'speed': 1.0}, bgm_fade=1500, chapter='vn.tide.ch.2')

scene('ch2_pier_secret', 'art/bg-harbor-dusk.webp', 'tide-dusk',
      [('linxi', 'normal', 'left'), ('chenyu', 'normal', 'right')],
      [
          L(None, '下午三点差五分。货箱吊了起来，陈屿站在船舷边扶着绳子。', 'Five to three. The crate rose into the air; Chen Yu stood at the rail, steadying the line.'),
          L(None, '第三根缆桩的绳子，发出一声细微的、纤维断裂的轻响。', 'The rope on the third post made a faint sound — fibers giving way.'),
          L('linxi', '（就是现在——）', '(Now —)'),
      ],
      choices=[
          ('vn.tide.c.shout', '大声喊他躲开', 'Shout for him to move', 'ch2_shout', None, [('trust', 'add', 1), ('shouted', 'set', True)]),
          ('vn.tide.c.silent', '……没能喊出口', '…Freeze, unable to shout', 'ch2_silent', None, [('chenyu_hurt', 'set', True)]),
      ])

scene('ch2_shout', 'art/bg-harbor-dusk.webp', 'tide-dusk',
      [('linxi', 'normal', 'left'), ('chenyu', 'normal', 'right')],
      [
          L('linxi', '陈屿！躲开——绳子要断了！', 'Chen Yu! Move — the rope is going!'),
          QUAKE(9, 6, 650),
          L(None, '他几乎是本能地扑向一边。下一秒，绳子断了，货箱轰地砸进水里，溅起一人高的浪。', 'He threw himself aside on instinct. A second later the rope snapped and the crate crashed into the water, throwing up a man-high spray.'),
          L('chenyu', '……你怎么知道的？', '…How did you know?'),
          L(None, '我把信递给他。他的手还有点抖。', 'I handed him the letter. His hand was still shaking a little.'),
          L('chenyu', '明天的邮戳。……你刚才要是没喊，我就站那儿了。', "Tomorrow's postmark. …If you hadn't shouted, I'd have been standing right there."),
          L('linxi', '对不起。我本来想早点说的，怕你笑我。', "I'm sorry. I wanted to tell you sooner. I was afraid you'd laugh."),
          L('chenyu', '下次——不管多离谱，先说。答应我。', 'Next time — no matter how absurd it sounds, tell me first. Promise.'),
          SP(('linxi', 'smile', 'left'), ('chenyu', 'normal', 'right')),
          L('linxi', '嗯。答应你。', 'Okay. I promise.'),
      ], next_='ch2_evening')

scene('ch2_silent', 'art/bg-harbor-dusk.webp', 'tide-dusk',
      [('linxi', 'normal', 'left'), ('chenyu', 'normal', 'right')],
      [
          L(None, '声音卡在喉咙里。就是那么一瞬——绳子断了。', 'The shout stuck in my throat. One instant — and the rope snapped.'),
          QUAKE(7, 5, 550),
          L(None, '货箱擦着陈屿的肩膀砸进水里。他被带倒在甲板上，左手腕扭伤了。', 'The crate grazed Chen Yu\'s shoulder and crashed into the water. He went down on the deck, left wrist sprained.'),
          L('chenyu', '嘶……没事，没事。就是手腕……', 'Ow… I\'m fine, I\'m fine. Just the wrist…'),
          L('linxi', '陈屿！对不起，我——我明明知道的！', "Chen Yu! I'm sorry — I knew! I knew and I—"),
          L('chenyu', '……你知道？', '…You knew?'),
          L(None, '我把信递给他。他看了很久，久到我以为他会生气。', 'I handed him the letter. He read it for a long time — long enough that I thought he would be angry.'),
          L('chenyu', '……下次有这种事，第一个告诉我。别一个人扛。', '…Next time something like this happens, tell me first. Don\'t carry it alone.'),
          L('linxi', '嗯。我发誓。', 'I swear.'),
          L(None, '他的手腕缠上了绷带。那天晚上，我在塔上坐了很久。', 'His wrist was bandaged. That night, I sat in the tower for a long time.'),
      ], next_='ch2_evening')

# ---------- Chapter 2 evening (logbook) ----------
scene('ch2_evening', 'art/bg-lighthouse-interior.webp', 'tide-night',
      [('linxi', 'normal', 'center')],
      [
          L(None, '那天晚上，我把这件事写进了守塔日志。爷爷的日志，写了四十年。', "That night I wrote it all in the keeper's log. Grandfather kept that log for forty years."),
          L('linxi', '「下午三点，第三根缆桩绳索断裂。无人员伤亡。」……', '"15:00. Rope on post three snapped. No injuries." …'),
          L(None, '翻到日志的最后一页，爷爷的字迹停在三年前。', "On the log's last page, Grandfather's handwriting stops three years ago."),
          L('linxi', '「潮汐有时会把明天的东西，提前送到岸上。收到的人，要替明天把话说出口。」', '"Sometimes the tide delivers tomorrow\'s things a day early. Whoever receives them must speak for tomorrow."'),
          L(None, '爷爷……你也收到过这样的信吗？', 'Grandfather… did you receive letters like this too?'),
          L('linxi', '「说出口的话，才算数。烂在心里的话，潮水会收回去。」', '"Words spoken aloud count. Words left to rot in the heart, the tide takes back."'),
          L(None, '我合上日志。窗外，灯塔的光一圈一圈扫过海面，像一句没有说完的话。', 'I closed the log. Outside, the beam swept the sea round and round, like a sentence left unfinished.'),
          LABEL('window'),
          L('linxi', '替明天把话说出口……我记住了，爷爷。', "Speak for tomorrow… I'll remember, Grandfather."),
          WHEN({'flag': 'opened_early', 'op': 'truthy'}, 'early'),
          L(None, '（日志的边角，我补了一行小字：那天我立刻拆开了信。拆开的那一刻，事情就开始了——而我庆幸它开始了。）', '(In the margin I added a small note: that day I opened the letter at once. The moment I did, everything began — and I am glad it began.)'),
          ELSE('early'),
          L(None, '（日志的边角，我补了一行小字：那封信在镇纸下压了整整一天。那一天里我无数次想拆开它——下一次，我不会等了。）', '(In the margin I added a small note: the letter sat under the paperweight for a whole day, and a hundred times I nearly opened it. Next time, I will not wait.)'),
          MACRO('log_note', {'key': 'vn.tide.ch2_evening.lognote'}),
      ], next_='ch3_letter2', transition={'kind': 'crossfade', 'timeMs': 900}, bgm_fade=2000, chapter='vn.tide.ch.2',
      regions=[{'x': 58, 'y': 8, 'w': 38, 'h': 52, 'target': 'ch2_evening:window'}])

# ---------- Chapter 3 ----------
scene('ch3_letter2', 'art/bg-lighthouse-interior.webp', 'tide-night',
      [('linxi', 'normal', 'center')],
      [
          L(None, '三天后的退潮，信箱里又多了一封信。', 'Three days later, at low tide, another letter appeared in the box.'),
          L('linxi', '又是明天的邮戳……', "Tomorrow's postmark again…"),
          L('linxi', '「明晚涨潮时，灯塔的灯会熄灭十分钟。雾里有一条船，它看不见礁石。」', '"Tomorrow night at high tide, the lighthouse lamp will go out for ten minutes. A boat in the fog will not see the reef."'),
          L('linxi', '「灯灭之前，备好油灯。」', '"Before the light dies, have the oil lamp ready."'),
          L(None, '灯塔的灯，是爷爷留下的老式旋转灯。熄灭十分钟——雾夜里，足够一条船撞上礁石。', "The lamp is my grandfather's old rotating light. Ten dark minutes in fog is enough for a boat to find the reef."),
          L('linxi', '油灯我一个人也能备。可是……', 'I could ready the oil lamp alone. But…'),
          L(None, '我想起陈屿的话：不管多离谱，先说。', "I remembered Chen Yu's words: no matter how absurd, tell me first."),
      ],
      choices=[
          ('vn.tide.c.truth', '把两封信的事全告诉陈屿', 'Tell Chen Yu everything', 'ch3_truth', None, [('truth_told', 'set', True), ('trust', 'add', 1)]),
          ('vn.tide.c.together', '和陈屿一起读这封信', 'Read this letter together with Chen Yu', 'ch3_truth', {'flag': 'trust', 'op': 'gte', 'value': 1}, [('truth_told', 'set', True), ('trust', 'add', 1), ('read_together', 'set', True)]),
          ('vn.tide.c.alone', '一个人守灯', 'Keep the light alone', 'ch3_alone', None, [('truth_told', 'set', False)]),
      ], transition={'kind': 'scroll', 'direction': 'left', 'timeMs': 900}, chapter='vn.tide.ch.3')

scene('ch3_truth', 'art/bg-lighthouse-interior.webp', 'tide-night',
      [('linxi', 'normal', 'left'), ('chenyu', 'normal', 'right')],
      [
          L('chenyu', '所以……第一封信，也是这么来的。', 'So… the first letter came the same way.'),
          L('linxi', '嗯。我不知道写信的是谁。只知道它说的，都应验了。', "Yes. I don't know who writes them. I only know they've been right."),
          L('chenyu', '那今晚我陪你守。油灯、备用芯、火柴——我都带来了。', "Then tonight I'll keep watch with you. Oil lamp, spare wick, matches — I brought them all."),
          L('linxi', '陈屿，你的手腕还没好……', 'Chen Yu, your wrist—'),
          L('chenyu', '一只手也够点灯。再说了——', "One hand is enough to light a lamp. Besides—"),
          SP(('linxi', 'smile', 'left'), ('chenyu', 'normal', 'right')),
          L('chenyu', '你说过，下次第一个告诉我。你做到了。', 'You promised to tell me first. You kept that promise.'),
          L(None, '涨潮时分，雾漫了上来。旋转灯的光柱，一圈一圈扫过海面。', 'At high tide the fog rolled in. The rotating beam swept the sea, round and round.'),
          CG('cg_lamp'),
          FLASH('#000000', 500),
          L(None, '然后——灯，灭了。', 'Then — the light went out.'),
          L('chenyu', '油灯！就是现在！', 'The oil lamp! Now!'),
          FLASH('#ffca7a', 350),
          L(None, '火柴擦亮的瞬间，我听见雾里传来船的汽笛，远远的，正在转向。', 'As the match flared, I heard a ship\'s horn in the fog, far off, turning away.'),
          L(None, '十分钟后，旋转灯重新亮起。海面上，什么都没有发生。', 'Ten minutes later the great lamp lit again. On the sea, nothing had happened.'),
          L('linxi', '……它看见了。它看见我们的油灯了。', '…It saw us. It saw our little oil lamp.'),
          L('chenyu', '嗯。一盏小灯，也能把船带回家。', 'Yeah. Even a small light can bring a ship home.'),
      ], next_='end_good', particles={'kind': 'rain', 'count': 70, 'speed': 1.4}, chapter='vn.tide.ch.3')

scene('ch3_alone', 'art/bg-lighthouse-interior.webp', 'tide-night',
      [('linxi', 'normal', 'center')],
      [
          L(None, '我没有去找陈屿。他的手腕还缠着绷带——我不想再欠他什么。', "I didn't go to Chen Yu. His wrist was still bandaged — I didn't want to owe him more."),
          L(None, '我备好了油灯，擦亮了备用透镜，一个人爬上灯塔。', 'I readied the oil lamp, polished the spare lens, and climbed the tower alone.'),
          L(None, '涨潮时分，雾漫了上来。旋转灯的光柱，一圈一圈扫过海面。', 'At high tide the fog rolled in. The rotating beam swept the sea, round and round.'),
          FLASH('#000000', 500),
          L(None, '然后——灯，灭了。', 'Then — the light went out.'),
          L('linxi', '油灯……油灯在哪儿？！', 'The oil lamp… where did I put it?!'),
          L(None, '黑暗里，我摸索了很久。汽笛声越来越近，近得能听见船身擦过礁石的闷响。', 'In the dark I fumbled for a long time. The horn grew closer — close enough to hear a hull scrape the reef.'),
          L(None, '油灯终于亮起来的时候，那条船已经擦着礁石过去了。船舷刮花了一片，没有人受伤。', 'When the oil lamp finally caught, the boat had already scraped past the reef. A scarred hull, nobody hurt.'),
          L('linxi', '……差一点。只差一点。', '…So close. So close.'),
          L(None, '十分钟后，旋转灯重新亮起。我坐在塔顶，看着天一点点亮起来。', 'Ten minutes later the great lamp lit again. I sat at the top of the tower and watched the sky pale.'),
          L(None, '有些话，不说出口，就会变成一个人的夜晚。', 'Some things, left unsaid, become a night you spend alone.'),
      ], next_='end_normal', particles={'kind': 'rain', 'count': 70, 'speed': 1.4}, chapter='vn.tide.ch.3')

scene('end_good', 'art/bg-harbor-dusk.webp', 'tide-dusk',
      [('linxi', 'smile', 'left'), ('chenyu', 'normal', 'right')],
      [
          L(None, '第二天退潮，信箱里是空的。第三天，也是空的。', 'The next low tide, the mailbox was empty. The day after, empty too.'),
          L('chenyu', '信不来了？', 'No more letters?'),
          L('linxi', '嗯。也许……它要说的，都说完了。', "No. Maybe… it said everything it needed to say."),
          L('chenyu', '那以后换我提醒你。绳子也好，灯也好——先说。', "Then from now on, I'll be the one who reminds you. Ropes or lamps — tell me first."),
          L('linxi', '好。……陈屿，谢谢你陪我守那一夜。', 'Okay. …Chen Yu, thank you for keeping that night with me.'),
          L('chenyu', '守塔的，灯塔的光，从来不是一个人点的。', "Keeper — a lighthouse light was never lit by one person alone."),
          L(None, '潮水退去，又涨起。灯塔的光，一圈一圈，扫过归航的海。', 'The tide ebbs and returns. The lighthouse beam sweeps the homeward sea, round and round.'),
          L(None, '——《潮汐信》· 好结局「灯塔的光」', '— Letters of the Tide · Good Ending: "The Lighthouse Light"'),
      ], ending='good', transition={'kind': 'mosaic', 'timeMs': 1100})

scene('end_normal', 'art/bg-harbor-dusk.webp', 'tide-dusk',
      [('linxi', 'normal', 'center')],
      [
          L(None, '第二天退潮，信箱里是空的。第三天，也是空的。', 'The next low tide, the mailbox was empty. The day after, empty too.'),
          L(None, '那条船的船长寄来一封感谢信——普通的信，昨天的邮戳。', "The boat's captain sent a letter of thanks — an ordinary letter, yesterday's postmark."),
          L('linxi', '「多谢那盏小油灯。」……他看见了。哪怕晚了一点，他还是看见了。', '"Thank you for the little oil lamp." …He saw it. Late, but he saw it.'),
          L(None, '陈屿的手腕好了。他站在码头上，远远朝灯塔挥手。', "Chen Yu's wrist healed. He stood on the pier and waved at the tower from afar."),
          L('linxi', '（下一次……下一次，我一定先说。）', '(Next time… next time, I will tell him first.)'),
          L(None, '潮水退去，又涨起。有些话，要等下一次涨潮，才说得出口。', 'The tide ebbs and returns. Some words must wait for the next tide to be spoken.'),
          L(None, '——《潮汐信》· 普通结局「退潮之后」', '— Letters of the Tide · Normal Ending: "After the Ebb"'),
      ], ending='normal')

# ---------- assemble ----------
K('vn.tide.title', '潮汐信', 'Letters of the Tide')
K('vn.tide.char.linxi', '林汐', 'Lin Xi')
K('vn.tide.char.chenyu', '陈屿', 'Chen Yu')
K('vn.tide.end.good', '好结局 · 灯塔的光', 'Good Ending · The Lighthouse Light')
K('vn.tide.end.normal', '普通结局 · 退潮之后', 'Normal Ending · After the Ebb')
K('vn.tide.cg.lamp', '灯塔之夜', 'The Night of the Lamp')
K('vn.tide.ch.1', '第一章 · 明天的信', 'Chapter 1 · Tomorrow\'s Letter')
K('vn.tide.ch.2', '第二章 · 第三根缆桩', 'Chapter 2 · The Third Post')
K('vn.tide.ch.3', '第三章 · 守灯之夜', 'Chapter 3 · The Night Watch')
K('vn.tide.ch2_evening.lognote', '日志写完，墨迹未干。', 'The log entry is done; the ink is still wet.')
K('vn.tide.macro.tide', '窗外，潮声一遍遍漫过礁石。', 'Outside, the tide washed over the reef, again and again.')

story_scenes = []
voice_assets = []
for sc in SCENES:
    lines = []
    pending_fx, pending_cg = [], None
    pending_extra = {}
    for i, item in enumerate(sc['lines']):
        if item[0] == '@sprites':
            lines.append({'@sprites': item[1]}); continue
        if item[0] == '@fx':
            pending_fx.extend(item[1]); continue
        if item[0] == '@cg':
            pending_cg = item[1]; continue
        if item[0] == '@when':
            pending_extra['when'] = item[1]; pending_extra['condGroup'] = item[2]; continue
        if item[0] == '@else':
            pending_extra['elseOf'] = True; pending_extra['condGroup'] = item[1]; continue
        if item[0] == '@quake':
            pending_extra['quake'] = item[1]; continue
        if item[0] == '@flash':
            pending_extra['flash'] = item[1]; continue
        if item[0] == '@label':
            pending_extra['label'] = item[1]; continue
        if item[0] == '@macro':
            lines.append({'textKey': '', 'macro': item[1], 'args': item[2]}); continue
        sp, zh, en = item
        key = f"vn.tide.{sc['id']}.{len([l for l in lines if '@sprites' not in l and not l.get('macro')])}"
        K(key, zh, en)
        line = {'textKey': key}
        if sp: line['speaker'] = sp
        li = len([l for l in lines if '@sprites' not in l])
        if sp:
            line['voice'] = {'zh-CN': f'voice/{sc["id"]}-{li}-zh.ogg', 'en': f'voice/{sc["id"]}-{li}-en.ogg'}
            voice_assets += [line['voice']['zh-CN'], line['voice']['en']]
        if pending_fx:
            line['effects'] = [{'flag': f, 'op': op, 'value': v} for f, op, v in pending_fx]; pending_fx = []
        if pending_cg:
            line['unlockCg'] = pending_cg; pending_cg = None
        if pending_extra:
            line.update(pending_extra); pending_extra = {}
        lines.append(line)
    # fold @sprites markers into the following line
    folded, pending_sprites = [], None
    for l in lines:
        if '@sprites' in l:
            pending_sprites = [{'character': c, 'expression': e, 'position': p} for c, e, p in l['@sprites']]
            continue
        if pending_sprites:
            l['sprites'] = pending_sprites; pending_sprites = None
        folded.append(l)
    out = {'id': sc['id'], 'lines': folded}
    if sc['bg']: out['background'] = sc['bg']
    if sc['bgm']: out['bgm'] = sc['bgm']
    if sc['sprites']:
        out['sprites'] = [{'character': c, 'expression': e, 'position': p} for c, e, p in sc['sprites']]
    if sc['choices']:
        out['choices'] = []
        for choice in sc['choices']:
            key, zh, en, target, cond, fx = choice[:6]
            image_id = choice[6] if len(choice) > 6 else None
            K(key, zh, en)
            ch = {'textKey': key, 'target': target}
            if cond: ch['condition'] = cond
            if fx: ch['effects'] = [{'flag': f, 'op': op, 'value': v} for f, op, v in fx]
            if image_id:
                ch['image'] = {
                    loc: {'normal': f'art/btn-{image_id}-{lang}-normal.png',
                          'hover': f'art/btn-{image_id}-{lang}-hover.png',
                          'pressed': f'art/btn-{image_id}-{lang}-pressed.png'}
                    for loc, lang in [('zh-CN', 'zh'), ('en', 'en')]
                }
            out['choices'].append(ch)
    if sc['next']: out['next'] = sc['next']
    if sc['ending']: out['ending'] = sc['ending']
    if sc['unlock_cg']: out['unlockCg'] = sc['unlock_cg']
    if sc.get('transition'): out['transition'] = sc['transition']
    if sc.get('particles'): out['particles'] = sc['particles']
    if sc.get('movie'): out['movie'] = sc['movie']
    if sc.get('regions'): out['regions'] = sc['regions']
    if sc.get('chapter'): out['chapterKey'] = sc['chapter']
    elif sc['id'].startswith('ch1'): out['chapterKey'] = 'vn.tide.ch.1'
    elif sc['id'].startswith('ch2'): out['chapterKey'] = 'vn.tide.ch.2'
    else: out['chapterKey'] = 'vn.tide.ch.3'
    if sc.get('bgm_fade'): out['bgmFadeMs'] = sc['bgm_fade']
    story_scenes.append(out)

story = {
    'formatVersion': 1,
    'id': 'letters-of-the-tide',
    'titleKey': 'vn.tide.title',
    'version': '1.0.0',
    'startScene': 'ch1_open',
    'characters': [
        {'id': 'linxi', 'nameKey': 'vn.tide.char.linxi', 'color': '#ffd9a0',
         'expressions': {'normal': 'art/linxi-normal.webp', 'smile': 'art/linxi-smile.webp'},
         'layered': {'base': 'art/linxi-base.webp',
                     'faces': {'normal': 'art/linxi-face-normal.webp', 'smile': 'art/linxi-face-smile.webp'},
                     'blinkFace': 'art/linxi-face-blink.webp', 'blinkEveryMs': 4200}},
        {'id': 'chenyu', 'nameKey': 'vn.tide.char.chenyu', 'color': '#a8d8ff',
         'expressions': {'normal': 'art/chenyu-normal.webp'}},
    ],
    'macros': {
        'log_note': {'params': ['key'], 'lines': [
            {'textKey': '${key}'},
            {'textKey': 'vn.tide.macro.tide'},
        ]},
    },
    'scenes': story_scenes,
    'endings': [
        {'id': 'good', 'titleKey': 'vn.tide.end.good', 'kind': 'good'},
        {'id': 'normal', 'titleKey': 'vn.tide.end.normal', 'kind': 'normal'},
    ],
    'cgs': [{'id': 'cg_lamp', 'titleKey': 'vn.tide.cg.lamp', 'asset': 'art/cg-lighthouse-letter.webp'}],
}
story['assets'] = sorted(set(
    ['art/linxi-normal.webp', 'art/linxi-smile.webp', 'art/chenyu-normal.webp',
     'art/linxi-base.webp', 'art/linxi-face-normal.webp', 'art/linxi-face-smile.webp', 'art/linxi-face-blink.webp',
     'art/bg-lighthouse-interior.webp', 'art/bg-harbor-street.webp', 'art/bg-harbor-dusk.webp',
     'art/cg-lighthouse-letter.webp', 'movie/op.webm'] +
    [f'art/btn-{b}-{lang}-{st}.png' for b in ('tell', 'secret') for lang in ('zh', 'en') for st in ('normal', 'hover', 'pressed')] +
    voice_assets))

os.makedirs(os.path.join(ROOT, 'locales'), exist_ok=True)
json.dump(story, open(os.path.join(ROOT, 'story.json'), 'w'), ensure_ascii=False, indent=2)
json.dump({'locale': 'zh-CN', 'entries': ZH}, open(os.path.join(ROOT, 'locales', 'zh-CN.json'), 'w'), ensure_ascii=False, indent=2)
json.dump({'locale': 'en', 'entries': EN}, open(os.path.join(ROOT, 'locales', 'en.json'), 'w'), ensure_ascii=False, indent=2)

total_lines = sum(len(s['lines']) for s in story_scenes)
spoken = sum(1 for s in story_scenes for l in s['lines'] if l.get('speaker'))
print(f"scenes={len(story_scenes)} lines={total_lines} spoken={spoken} keys={len(ZH)} voice_files={len(voice_assets)}")
assert set(ZH) == set(EN), 'locale key mismatch'
print('zh/en key parity OK')
