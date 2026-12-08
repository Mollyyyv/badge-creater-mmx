/*!
 * save-generation.js — 「原图 + 生成记录 + 调用关联」一次性入库（含事务回滚后的素材挽救）
 *
 * 为什么单独成模块（C2）：putAsset 先把文件写进 data/images，再 INSERT assets 行；这两步和
 * createGeneration / linkInvocation 在同一个 db.tx 里。只要后面任何一步抛错，事务回滚会带走
 * assets 行，**文件却留在磁盘上**。旧实现在 catch 里一律 asset=null + 「图片未落盘」+ 15 分钟
 * 内存兜底 —— 图明明在磁盘上，却被说成没落盘，内存条目过期后这张图就再也找不到了。
 *
 * 这里的口径（按评审结论）：
 *  ① putAsset 自己失败 → put-failed：它已清理半截文件，调用方照旧走内存兜底；
 *  ② putAsset 成功、事务回滚 → 先把 assets 行按原 id/原文件补回来（recoverAsset），
 *     再用新事务重试一次 createGeneration（**不重跑 putAsset**，否则会多出第二个文件）：
 *       · 成功 → recovered（素材与记录都在，响应可指向 /api/assets/:id）
 *       · 失败 → asset-only（**保留素材**，提示「图片已保存，但生成记录未写入」）
 *  ③ 连行都补不回来 → discarded：删掉文件（绝不留有文件没行的孤儿），调用方走内存兜底。
 *
 * 抽成独立模块而不是写在 server.js 里，是为了能让测试直接注入 createGeneration 失败，
 * 不必起 HTTP 服务。
 */
'use strict';

/**
 * @param {object} deps
 * @param {{tx:Function}} deps.db
 * @param {object} deps.repo
 * @param {{buffer:Buffer, mime:string, source?:string, meta?:object}} deps.asset  putAsset 入参
 * @param {object} deps.generation  createGeneration 入参（invocationId / assetId 由本模块填）
 * @param {{id:string}} [deps.invocation]  已提交的调用记录（正常路径在事务外就已创建）
 * @param {object} [deps.invocationInput]  没有已提交的调用记录时，用于 repo.createInvocation 的入参
 * @returns {{outcome:'ok'|'recovered'|'asset-only'|'discarded'|'put-failed',
 *   asset:object|null, generation:object|null, invocation:object|null, warning:string, error:Error|null}}
 */
function saveGenerationWithAsset(deps) {
  const d = deps || {};
  const db = d.db;
  const repo = d.repo;
  if (!db || typeof db.tx !== 'function') throw new TypeError('saveGenerationWithAsset 需要 db.tx');
  if (!repo) throw new TypeError('saveGenerationWithAsset 需要 repo');

  const assetInput = d.asset || {};
  const genInput = d.generation || {};
  let invocation = d.invocation || null;
  /* 在事务里新建的调用记录会随回滚一起消失：重试时必须在当前事务里重建，
   * 否则会拿一个已不存在的 invocationId 去建 generation（必然 404）。 */
  let invocationEphemeral = false;

  function ensureInvocation() {
    if (invocation && invocation.id && !invocationEphemeral) return invocation.id;
    invocation = repo.createInvocation(d.invocationInput || {});
    invocationEphemeral = true;
    return invocation && invocation.id ? invocation.id : '';
  }

  /** 事务内：建（或确认）调用记录 → 写生成记录 → 建关联（素材已存在，不再触碰文件） */
  function writeRecordTx(assetId) {
    let gen = null;
    db.tx(() => {
      const invocationId = ensureInvocation();
      gen = repo.createGeneration(Object.assign({}, genInput, { invocationId, assetId }));
      repo.linkInvocation(invocationId, gen.id);
    });
    return gen;
  }

  let asset = null;
  let gen = null;
  try {
    db.tx(() => {
      const invocationId = ensureInvocation();
      asset = repo.putAsset(assetInput);
      gen = repo.createGeneration(Object.assign({}, genInput, { invocationId, assetId: asset.id }));
      repo.linkInvocation(invocationId, gen.id);
    });
    return { outcome: 'ok', asset, generation: gen, invocation, warning: '', error: null };
  } catch (e) {
    if (!asset) {
      /* putAsset 自己失败：它内部已删掉半截文件，没有可挽救的素材 */
      return { outcome: 'put-failed', asset: null, generation: null, invocation, warning: '', error: e };
    }

    /* 文件已落盘、assets 行随事务回滚 —— 先把行补回来 */
    const rec = repo.recoverAsset(asset);
    if (!rec || rec.kept !== true || !rec.asset) {
      const deleted = !!(rec && rec.deleted);
      const reason = rec && rec.reason ? rec.reason : 'unknown';
      return {
        outcome: 'discarded',
        asset: null,
        generation: null,
        invocation,
        warning: reason === 'file-missing'
          ? '图片未能入库（原文件已丢失），仅保留 15 分钟'
          : (deleted
            ? '图片未能入库，已删除临时文件，仅保留 15 分钟'
            : '图片入库失败，临时文件未能删除（可能残留），仅保留 15 分钟'),
        error: e,
      };
    }
    asset = rec.asset;

    /* 行补回来了（或本来就在）→ 换一个新事务重试一次记录写入 */
    try {
      gen = writeRecordTx(asset.id);
      return { outcome: 'recovered', asset, generation: gen, invocation, warning: '', error: e };
    } catch (e2) {
      return {
        outcome: 'asset-only',
        asset,
        generation: null,
        invocation,
        warning: '图片已保存，但生成记录未写入',
        error: e2,
      };
    }
  }
}

module.exports = { saveGenerationWithAsset };
