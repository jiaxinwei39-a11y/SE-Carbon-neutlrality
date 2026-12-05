<script setup lang="ts">
import { onMounted, ref } from 'vue'
import AppCard from '@/components/AppCard.vue'
import AppTag from '@/components/AppTag.vue'
import AppSelect from '@/components/AppSelect.vue'
import AppButton from '@/components/AppButton.vue'
import AppModal from '@/components/AppModal.vue'
import { listAdminProducts, createProduct, updateProduct } from '@/api/admin'
import { errorMessage } from '@/api/http'
import { fmtPoints } from '@/utils/format'
import { useToast } from '@/composables/useToast'
import type { Product } from '@/types'

const list = ref<Product[]>([])
const loading = ref(true)
const err = ref('')
const status = ref<'ALL' | 'ON' | 'OFF'>('ALL')

const statusOptions = [
  { value: 'ALL', label: '全部状态' },
  { value: 'ON', label: '上架中' },
  { value: 'OFF', label: '已下架' }
]

const { toast } = useToast()

async function load() {
  loading.value = true
  err.value = ''
  try {
    const page = await listAdminProducts({ page: 1, size: 50 })
    list.value = status.value === 'ALL' ? page.items : page.items.filter((p) => p.status === status.value)
  } catch (e) {
    err.value = errorMessage(e, '商品加载失败')
  } finally {
    loading.value = false
  }
}

/* ---------------- 编辑（积分单价 / 库存） ---------------- */
const editOpen = ref(false)
const saving = ref(false)
const formErr = ref('')
const editing = ref<Product | null>(null)
const form = ref({ name: '', icon: '', desc: '', points: 0, stock: 0 })

/**
 * 打开弹窗时的表单基线。
 * 只发"相对基线有改动"的字段：否则 A 打开弹窗、B 改了图文，A 只改库存保存时
 * 会把 B 的改动覆盖回旧值（后端行锁识别不了"你提交的就是旧值"）。
 */
const baseline = ref<{ name: string; icon: string; desc: string; points: number; stock: number } | null>(null)

/** 图标留空按默认图标处理，与 Mock / 后端 requiredIcon（空串 40000）保持一致 */
const DEFAULT_ICON = '🎁'

function openEdit(p: Product) {
  editing.value = p
  form.value = { name: p.name, icon: p.icon, desc: p.desc ?? '', points: p.points, stock: p.stock }
  baseline.value = { ...form.value }
  formErr.value = ''
  editOpen.value = true
}

/** 按基线算差异；没有差异返回 null */
function buildPatch() {
  const base = baseline.value
  if (!base) return null
  const next = {
    name: form.value.name.trim(),
    icon: form.value.icon.trim() || DEFAULT_ICON,
    desc: form.value.desc.trim(),
    points: Number(form.value.points),
    stock: Number(form.value.stock),
  }
  const patch: { name?: string; icon?: string; desc?: string; points?: number; stock?: number } = {}
  if (next.name !== base.name) patch.name = next.name
  if (next.icon !== base.icon) patch.icon = next.icon
  if (next.desc !== base.desc) patch.desc = next.desc
  if (next.points !== base.points) patch.points = next.points
  if (next.stock !== base.stock) patch.stock = next.stock
  return patch
}

async function submitEdit() {
  if (!editing.value) return
  const points = Number(form.value.points)
  const stock = Number(form.value.stock)
  const name = form.value.name.trim()
  const icon = form.value.icon.trim() || DEFAULT_ICON
  const desc = form.value.desc.trim()
  // 前端先挡一遍，减少一次无意义的往返；真正的校验在后端
  if (!name) {
    formErr.value = '请填写商品名称'
    return
  }
  if ([...icon].length > 2) {
    formErr.value = '图标请填 1~2 个字符（建议单个 emoji）'
    return
  }
  if ([...desc].length > 200) {
    formErr.value = '商品说明最长 200 个字'
    return
  }
  if (!Number.isInteger(points) || points < 1) {
    formErr.value = '积分单价必须是大于 0 的整数'
    return
  }
  if (!Number.isInteger(stock) || stock < 0) {
    formErr.value = '库存必须是不小于 0 的整数'
    return
  }
  const patch = buildPatch()
  if (!patch) return
  if (Object.keys(patch).length === 0) {
    editOpen.value = false
    toast('没有需要保存的改动')
    return
  }
  saving.value = true
  formErr.value = ''
  try {
    const updated = await updateProduct(editing.value.productId, patch)
    editOpen.value = false
    toast(`已保存：${updated.name}`)
    await load()
  } catch (e) {
    formErr.value = errorMessage(e, '保存失败，请重试')
  } finally {
    saving.value = false
  }
}

/* ---------------- 上下架 ---------------- */
const togglingId = ref('')

async function toggleStatus(p: Product) {
  togglingId.value = p.productId
  try {
    const next = p.status === 'ON' ? 'OFF' : 'ON'
    const updated = await updateProduct(p.productId, { status: next })
    toast(next === 'ON' ? `已上架：${updated.name}` : `已下架：${updated.name}（用户端立刻看不到）`)
    await load()
  } catch (e) {
    toast(errorMessage(e, '操作失败，请重试'))
  } finally {
    togglingId.value = ''
  }
}

onMounted(load)

/* ---------------- 新增商品 ---------------- */
const createOpen = ref(false)
const creating = ref(false)
const createErr = ref('')
const createForm = ref({ name: '', icon: '🎁', points: 500, stock: 10, desc: '' })

function openCreate() {
  createForm.value = { name: '', icon: '🎁', points: 500, stock: 10, desc: '' }
  createErr.value = ''
  createOpen.value = true
}

async function submitCreate() {
  const f = createForm.value
  // 本地只挡必然非法的输入，单价/库存的最终判定在服务端（40041/40042）
  if (!f.name.trim()) {
    createErr.value = '请填写商品名称'
    return
  }
  if (!Number.isInteger(Number(f.points)) || Number(f.points) < 1) {
    createErr.value = '积分单价必须是大于 0 的整数'
    return
  }
  if (!Number.isInteger(Number(f.stock)) || Number(f.stock) < 0) {
    createErr.value = '库存必须是不小于 0 的整数'
    return
  }
  creating.value = true
  createErr.value = ''
  try {
    const created = await createProduct({
      name: f.name.trim(),
      icon: f.icon.trim() || '🎁',
      points: Number(f.points),
      stock: Number(f.stock),
      desc: f.desc.trim() || undefined,
    })
    createOpen.value = false
    toast(`已新增商品：${created.name}（${created.productId}）`)
    await load()
  } catch (e) {
    createErr.value = errorMessage(e, '新增失败，请重试')
  } finally {
    creating.value = false
  }
}
</script>

<template>
  <div>
    <div class="admin-top">
      <div>
        <p class="crumb">管理端 / <b>商品管理</b></p>
        <h1>商品管理</h1>
        <p>可新增商品、改名称/图标/说明/积分/库存、上下架；图片上传（对象存储）仍属 P1</p>
      </div>
      <div style="display: flex; gap: 8px; align-items: center">
        <div style="width: 160px">
          <AppSelect v-model="status" :options="statusOptions" @update:model-value="load" />
        </div>
        <AppButton variant="primary" @click="openCreate">新增商品</AppButton>
      </div>
    </div>

    <div class="notice">
      改价只影响之后的兑换：已生成订单里存的是下单时的单价快照，不会被追溯修改。
    </div>

    <div v-if="loading" class="card"><div v-for="i in 5" :key="i" class="skel skel-row"></div></div>
    <div v-else-if="err" class="card" style="text-align: center">
      <p style="color: #be123c">{{ err }}</p>
      <button class="btn btn-secondary btn-sm" style="margin-top: 12px" @click="load">重试</button>
    </div>

    <AppCard v-else tight>
      <div class="table-wrap">
        <table class="table">
          <thead>
            <tr>
              <th>商品编号</th>
              <th>商品名称</th>
              <th class="r">所需积分</th>
              <th class="r">库存</th>
              <th>状态</th>
              <th>说明</th>
              <th style="width: 150px">操作</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="p in list" :key="p.productId">
              <td class="mono">{{ p.productId }}</td>
              <td class="t-strong">{{ p.icon }} {{ p.name }}</td>
              <td class="r num">{{ fmtPoints(p.points) }}</td>
              <td class="r num">{{ p.stock }}</td>
              <td>
                <AppTag :tone="p.status === 'ON' ? 'green' : 'gray'">{{ p.status === 'ON' ? '上架中' : '已下架' }}</AppTag>
              </td>
              <td class="hint">{{ p.stock === 0 ? '库存不足，用户端置灰' : p.desc || '—' }}</td>
              <td>
                <div style="display: flex; gap: 8px">
                  <button class="btn btn-ghost btn-sm" type="button" @click="openEdit(p)">编辑</button>
                  <button
                    class="btn btn-ghost btn-sm"
                    type="button"
                    :disabled="togglingId === p.productId"
                    @click="toggleStatus(p)"
                  >
                    {{ p.status === 'ON' ? '下架' : '上架' }}
                  </button>
                </div>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </AppCard>

    <AppModal v-model="editOpen" title="编辑商品" subtitle="名称/图标/说明/积分/库存都可改，改动会被记录" :closeable="!saving" wide>
      <div v-if="editing" class="stack">
        <div class="notice" style="margin: 0">{{ editing.icon }} {{ editing.name }}（{{ editing.productId }}）</div>
        <div class="row2">
          <div class="field">
            <label for="edit-name">商品名称<span class="req">*</span></label>
            <input id="edit-name" v-model="form.name" class="input" type="text" maxlength="30" />
          </div>
          <div class="field">
            <label for="edit-icon">图标</label>
            <input id="edit-icon" v-model="form.icon" class="input" type="text" maxlength="2" placeholder="🎁" />
            <p class="hint">留空自动用默认图标 🎁；建议单个 emoji（库表 VARCHAR(255)）</p>
          </div>
        </div>
        <div class="field">
          <label for="edit-desc">说明</label>
          <input id="edit-desc" v-model="form.desc" class="input" type="text" maxlength="200" placeholder="例如 校内咖啡店通用，有效期 30 天" />
          <p class="hint">改名/改说明只影响之后的兑换：已生成订单里存的是当时的快照</p>
        </div>
        <div class="field">
          <label for="points">所需积分<span class="req">*</span></label>
          <input id="points" v-model.number="form.points" class="input num" type="number" min="1" step="1" />
          <p class="hint">正整数。改价不影响已生成订单（订单里存的是快照单价）</p>
        </div>
        <div class="field">
          <label for="stock">库存<span class="req">*</span></label>
          <input id="stock" v-model.number="form.stock" class="input num" type="number" min="0" step="1" />
          <p class="hint">0 表示暂时兑完，用户端会置灰但仍可见</p>
        </div>
        <p v-if="formErr" class="err-msg">{{ formErr }}</p>
      </div>
      <template #footer>
        <AppButton variant="secondary" :disabled="saving" @click="editOpen = false">取消</AppButton>
        <AppButton variant="primary" :loading="saving" @click="submitEdit">保存</AppButton>
      </template>
    </AppModal>

    <AppModal
      v-model="createOpen"
      title="新增商品"
      subtitle="新增后默认上架，用户端立刻可见；也可先下架，等配好再上"
      :closeable="!creating"
      wide
    >
      <div class="stack">
        <div class="row2">
          <div class="field">
            <label for="new-name">商品名称<span class="req">*</span></label>
            <input id="new-name" v-model="createForm.name" class="input" type="text" placeholder="例如 定制环保帆布袋" maxlength="30" />
          </div>
          <div class="field">
            <label for="new-icon">图标</label>
            <input id="new-icon" v-model="createForm.icon" class="input" type="text" placeholder="🎁" maxlength="2" />
            <p class="hint">建议单个 emoji，库表是 VARCHAR(255)</p>
          </div>
        </div>

        <div class="row2">
          <div class="field">
            <label for="new-points">所需积分<span class="req">*</span></label>
            <input id="new-points" v-model.number="createForm.points" class="input num" type="number" min="1" step="1" />
          </div>
          <div class="field">
            <label for="new-stock">初始库存<span class="req">*</span></label>
            <input id="new-stock" v-model.number="createForm.stock" class="input num" type="number" min="0" step="1" />
            <p class="hint">0 表示暂时兑完，用户端置灰但仍可见</p>
          </div>
        </div>

        <div class="field">
          <label for="new-desc">说明（选填）</label>
          <input id="new-desc" v-model="createForm.desc" class="input" type="text" placeholder="例如 校内咖啡店通用，有效期 30 天" />
        </div>

        <p v-if="createErr" class="err-msg">{{ createErr }}</p>
      </div>
      <template #footer>
        <AppButton variant="secondary" :disabled="creating" @click="createOpen = false">取消</AppButton>
        <AppButton variant="primary" :loading="creating" @click="submitCreate">新增</AppButton>
      </template>
    </AppModal>
  </div>
</template>
