<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import AppCard from '@/components/AppCard.vue'
import AppTag from '@/components/AppTag.vue'
import AppSelect from '@/components/AppSelect.vue'
import AppButton from '@/components/AppButton.vue'
import AppModal from '@/components/AppModal.vue'
import { createRule, listRules } from '@/api/admin'
import { errorMessage } from '@/api/http'
import { fmtKg9 } from '@/utils/format'
import { MODES, MODE_META, modeLabel } from '@/utils/constants'
import { useToast } from '@/composables/useToast'
import type { CarbonRule, TripMode } from '@/types'

const rules = ref<CarbonRule[]>([])
const loading = ref(true)
const err = ref('')

const active = computed(() =>
  rules.value
    .filter((r) => r.status === 'ACTIVE')
    .slice()
    .sort((a, b) => (MODES.indexOf(a.mode) - MODES.indexOf(b.mode))),
)
const archived = computed(() =>
  rules.value
    .filter((r) => r.status === 'ARCHIVED')
    .slice()
    .sort((a, b) => (a.effectiveFrom < b.effectiveFrom ? 1 : -1)),
)

/** 某个已归档版本的区间终点：同方式里比它更晚的那个版本（没有则一直是它的 */
function closedAt(r: CarbonRule): string {
  const newer = rules.value
    .filter((x) => x.mode === r.mode && x.effectiveFrom > r.effectiveFrom)
    .sort((a, b) => (a.effectiveFrom < b.effectiveFrom ? -1 : 1))[0]
  return newer ? `${ruleTime(newer.effectiveFrom)} 前` : '被新版本替代'
}

async function load() {
  loading.value = true
  err.value = ''
  try {
    // 注意：必须拷贝成新数组/新对象。
    // mock 的 listRules() 直接返回内部的 rules 数组引用，新增规则时是「就地 unshift」，
    // 引用没变 → ref 认为没变化 → 保存成功后表格不刷新（这个 bug 就是 e2e 抓到的）。
    const list = await listRules()
    rules.value = list.map((r) => ({ ...r }))
  } catch (e) {
    err.value = errorMessage(e, '规则加载失败')
  } finally {
    loading.value = false
  }
}

/* ---------------- 新增规则版本 ---------------- */
const { toast } = useToast()
const createOpen = ref(false)
const saving = ref(false)
const formErr = ref('')

const modeOptions = MODES.map((m) => ({ value: m, label: `${MODE_META[m].icon} ${MODE_META[m].label}` }))

const form = ref({
  mode: 'BUS' as TripMode,
  baseFactor: 0.2 as number,
  modeFactor: 0.05 as number,
  pointsRatio: 10 as number,
  effectiveFrom: '',
  reason: '',
})

/** 该方式当前生效的版本：新版本保存后它会被归档 */
const currentActive = computed(() => rules.value.find((r) => r.mode === form.value.mode && r.status === 'ACTIVE'))

/**
 * 生效时间用「日期 + 时刻」，不是纯日期：
 * 后端 RuleCreateRequest.effectiveFrom 走 TimeUtil.parseIso()，
 * 必须是 yyyy-MM-dd'T'HH:mm:ss，只传 2026-11-30 会被判 40011（时间格式不正确）。
 * 另外规则不可追溯：生效时间必须严格晚于服务端当前时间，否则 409/40909。
 */
function defaultFrom(): string {
  const d = new Date(Date.now() + 3 * 60 * 1000)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`
}

/** yyyy-MM-dd HH:mm —— 表格里展示用，别把 T 直接露给运营看 */
function ruleTime(iso: string): string {
  return String(iso || '').replace('T', ' ').slice(0, 16)
}

function openCreate() {
  form.value = {
    mode: 'BUS',
    baseFactor: 0.2,
    modeFactor: 0.05,
    pointsRatio: 10,
    effectiveFrom: defaultFrom(),
    reason: '',
  }
  formErr.value = ''
  createOpen.value = true
}

async function submitCreate() {
  const f = form.value
  // 本地只做"必然错"的拦截，口径判断（追溯/重叠/因子合理性）交给服务端，避免两套规则
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(f.effectiveFrom)) {
    formErr.value = '请选择生效时间（精确到分钟）'
    return
  }
  if (new Date(f.effectiveFrom).getTime() <= Date.now()) {
    formErr.value = '生效时间必须晚于当前时间（规则不可追溯生效）'
    return
  }
  if (!Number.isInteger(Number(f.pointsRatio)) || Number(f.pointsRatio) < 1) {
    formErr.value = '积分比例必须是大于 0 的整数'
    return
  }
  // 变更原因是规格里的必填项（#13）：规则影响所有后续核算，必须留下"为什么改"
  const reason = f.reason.trim()
  if (!reason) {
    formErr.value = '请填写变更原因（会写入审计日志，供事后追溯）'
    return
  }
  if (reason.length > 100) {
    formErr.value = '变更原因不超过 100 字'
    return
  }
  saving.value = true
  formErr.value = ''
  try {
    const created = await createRule({
      mode: f.mode,
      baseFactor: Number(f.baseFactor),
      modeFactor: Number(f.modeFactor),
      pointsRatio: Number(f.pointsRatio),
      // 后端要 ISO 到秒：datetime-local 只给到分钟，这里补 :00
      effectiveFrom: f.effectiveFrom.length === 16 ? `${f.effectiveFrom}:00` : f.effectiveFrom,
      reason,
    })
    createOpen.value = false
    toast(`已新增规则版本 ${created.ruleId}，旧版本自动归档`)
    await load()
  } catch (e) {
    // 40907 区间重叠 / 40909 不可追溯：直接把后端原话展示给运营看
    formErr.value = errorMessage(e, '保存失败，请重试')
  } finally {
    saving.value = false
  }
}

onMounted(load)
</script>

<template>
  <div>
    <div class="admin-top">
      <div>
        <p class="crumb">管理端 / <b>核算规则</b></p>
        <h1>核算规则</h1>
        <p>规则按版本管理，历史行程必须能对上当时使用的版本</p>
      </div>
      <AppButton variant="primary" @click="openCreate">新增规则版本</AppButton>
    </div>

    <div class="notice">
      只允许「新增版本」，不允许改历史数值：保存后同一出行方式的旧版本自动归档，新版本从生效日期起接管；
      已发生的行程保存的是当时的因子快照，不会被重新核算。生效日期早于今天会被拒绝（规则不可追溯）。
    </div>

    <div v-if="loading" class="card"><div v-for="i in 5" :key="i" class="skel skel-row"></div></div>
    <div v-else-if="err" class="card" style="text-align: center">
      <p style="color: #be123c">{{ err }}</p>
      <button class="btn btn-secondary btn-sm" style="margin-top: 12px" @click="load">重试</button>
    </div>

    <template v-else>
      <AppCard title="当前生效版本" hint="新行程按这里的因子计算" tight>
        <div class="table-wrap">
          <table class="table">
            <thead>
              <tr>
                <th>规则编号</th>
                <th>版本</th>
                <th>出行方式</th>
                <th class="r">基准因子</th>
                <th class="r">方式因子</th>
                <th class="r">积分比例</th>
                <th>生效区间</th>
                <th>变更原因</th>
                <th>状态</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="r in active" :key="r.ruleId">
                <td class="mono">{{ r.ruleId }}</td>
                <td>{{ r.version }}</td>
                <td>{{ modeLabel(r.mode) }}</td>
                <td class="r num">{{ fmtKg9(r.baseFactor) }}</td>
                <td class="r num">{{ fmtKg9(r.modeFactor) }}</td>
                <td class="r num">{{ r.pointsRatio }} 分/kg</td>
                <td class="hint">{{ ruleTime(r.effectiveFrom) }} 起 · 长期有效</td>
                <td class="hint reason-cell" :title="r.changeReason || ''" data-check="rule-reason">
                  {{ r.changeReason || '—' }}
                </td>
                <td><AppTag tone="green">生效中</AppTag></td>
              </tr>
            </tbody>
          </table>
        </div>
      </AppCard>

      <AppCard title="历史版本" hint="只读，用于追溯当时用的是哪一版" tight style="margin-top: 16px">
        <div class="table-wrap">
          <table class="table">
            <thead>
              <tr>
                <th>规则编号</th>
                <th>版本</th>
                <th>出行方式</th>
                <th class="r">基准因子</th>
                <th class="r">方式因子</th>
                <th>生效区间</th>
                <th>变更原因</th>
                <th>状态</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="r in archived" :key="r.ruleId">
                <td class="mono">{{ r.ruleId }}</td>
                <td>{{ r.version }}</td>
                <td>{{ modeLabel(r.mode) }}</td>
                <td class="r num">{{ fmtKg9(r.baseFactor) }}</td>
                <td class="r num">{{ fmtKg9(r.modeFactor) }}</td>
                <td class="hint">{{ ruleTime(r.effectiveFrom) }} 起 → {{ closedAt(r) }}</td>
                <td class="hint reason-cell" :title="r.changeReason || ''" data-check="rule-reason">
                  {{ r.changeReason || '—' }}
                </td>
                <td><AppTag tone="gray">已归档</AppTag></td>
              </tr>
            </tbody>
          </table>
        </div>
      </AppCard>
    </template>

    <AppModal
      v-model="createOpen"
      title="新增规则版本"
      subtitle="只新增、不改历史；保存后同方式的旧版本自动归档"
      :closeable="!saving"
      wide
    >
      <div class="stack">
        <div class="field">
          <label>出行方式<span class="req">*</span></label>
          <AppSelect v-model="form.mode" :options="modeOptions" />
        </div>

        <div class="row2">
          <div class="field">
            <label for="rule-base">基准排放因子（kgCO₂e/km）<span class="req">*</span></label>
            <input id="rule-base" v-model.number="form.baseFactor" class="input num" type="number" step="0.000001" min="0" />
            <p class="hint">当前口径 0.200000</p>
          </div>
          <div class="field">
            <label for="rule-mode-factor">该方式排放因子（kgCO₂e/km）<span class="req">*</span></label>
            <input
              id="rule-mode-factor"
              v-model.number="form.modeFactor"
              class="input num"
              type="number"
              step="0.000001"
              min="0"
            />
            <p class="hint">必须小于基准因子；公交 0.05、地铁 0.03、骑行/步行 0</p>
          </div>
        </div>

        <div class="row2">
          <div class="field">
            <label for="rule-ratio">积分比例（分/kg）<span class="req">*</span></label>
            <input id="rule-ratio" v-model.number="form.pointsRatio" class="input num" type="number" step="1" min="1" />
            <p class="hint">减排量 × 该比例，向下取整</p>
          </div>
          <div class="field">
            <label for="rule-from">生效时间<span class="req">*</span></label>
            <input id="rule-from" v-model="form.effectiveFrom" class="input" type="datetime-local" />
            <p class="hint">必须晚于当前时刻（规则不可追溯生效）；当天零点已是过去，会被拒绝</p>
          </div>
        </div>

        <div class="field">
          <label for="rule-reason">变更原因<span class="req">*</span></label>
          <input
            id="rule-reason"
            v-model="form.reason"
            class="input"
            maxlength="100"
            placeholder="例：按产品口径把地铁方式因子从 0.04 调整为 0.03"
          />
          <p class="hint">必填，写入审计日志（t_audit_log.reason）供事后追溯；不超过 100 字</p>
        </div>

        <div class="notice" style="margin: 0">
          <b>生效区间预览：</b>新版本 <span class="mono">{{ ruleTime(form.effectiveFrom) || '—' }}</span> 起长期有效；
          <template v-if="currentActive">
            {{ modeLabel(currentActive.mode) }}当前版本 <span class="mono">{{ currentActive.ruleId }}</span> 的区间将被收口为
            <span class="mono">{{ ruleTime(currentActive.effectiveFrom) }}</span> 起 → <span class="mono">{{ ruleTime(form.effectiveFrom) || '新版本生效' }}</span> 前。
          </template>
          <template v-else>{{ modeLabel(form.mode) }}暂无生效版本，保存后直接生效。</template>
        </div>

        <p v-if="formErr" class="err-msg">{{ formErr }}</p>
      </div>

      <template #footer>
        <AppButton variant="secondary" :disabled="saving" @click="createOpen = false">取消</AppButton>
        <AppButton variant="primary" :loading="saving" @click="submitCreate">保存新版本</AppButton>
      </template>
    </AppModal>
  </div>
</template>
