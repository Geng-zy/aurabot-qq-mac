// @ts-check
// QZone 8 个 Web CGI 操作的请求构造与响应解析。

import {
  jsonFromBody,
  mapDetail,
  mapFeeds,
  mapMsgList,
  normalizeUploadImage,
  normalizeUin,
  parseJsLiteral,
  positiveInt,
  targetUins,
  ugcRight,
} from './qzone-parse.js'

/**
 * @typedef {import('./qzone-parse.js').JsonRecord} JsonRecord
 * @typedef {import('./qzone-session.js').QzoneCredential} QzoneCredential
 * @typedef {import('./qzone-session.js').QzoneSession} QzoneSession
 */

/**
 * 基于 QZone 会话构造 8 个 Web CGI 操作方法。
 * @param {QzoneSession} session
 */
export function createQzoneOps(session) {
  /**
   * @param {string} url
   * @param {Record<string, string>} fields
   * @param {string} referer
   * @returns {Promise<JsonRecord>}
   */
  async function postFormJson(url, fields, referer) {
    const text = await session.requestText(url, {
      method: 'POST',
      body: new URLSearchParams(fields).toString(),
      referer,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    })
    return jsonFromBody(text)
  }

  /** @param {Record<string, unknown>} [params] */
  async function getList(params = {}) {
    const cred = await session.credential()
    const uin = normalizeUin(params.target_uin || cred.uin)
    const common = {
      uin,
      ftype: '0',
      sort: '0',
      pos: String(Math.max(0, Number(params.pos) || 0)),
      num: String(positiveInt(params.num, 20, 50)),
      replynum: '100',
      g_tk: cred.bkn,
      code_version: '1',
      format: 'jsonp',
      callback: '_preloadCallback',
      need_private_comment: '1',
    }
    const referer = `https://user.qzone.qq.com/${uin}`
    let text = await session.requestText(
      `https://h5.qzone.qq.com/proxy/domain/taotao.qzone.qq.com/cgi-bin/emotion_cgi_msglist_v6?${new URLSearchParams(common)}`,
      { referer },
    )
    let data = jsonFromBody(text)
    if (data.code === -10000) {
      await session.sleep(2_500)
      const { callback: _ignored, ...rest } = common
      text = await session.requestText(
        `https://user.qzone.qq.com/proxy/domain/taotao.qzone.qq.com/cgi-bin/emotion_cgi_msglist_v6?${new URLSearchParams({ ...rest, format: 'json' })}`,
        { referer },
      )
      data = jsonFromBody(text)
    }
    session.assertResponse(data, 'msglist')
    return mapMsgList(data)
  }

  /** @param {Record<string, unknown>} [params] */
  async function getDetail(params = {}) {
    const cred = await session.credential()
    const uin = normalizeUin(params.target_uin || cred.uin)
    const tid = String(params.tid || '').trim()
    if (!tid) throw new Error('get_qzone_msg_detail 缺少 tid')
    const query = new URLSearchParams({
      tid,
      uin,
      t1_source: '1',
      not_trunc_con: '1',
      need_right: '1',
      not_adapt_outpic: '1',
      g_tk: cred.bkn,
      pos: String(Math.max(0, Number(params.pos) || 0)),
      num: String(positiveInt(params.num, 20, 50)),
    })
    const text = await session.requestText(
      `https://h5.qzone.qq.com/proxy/domain/taotao.qzone.qq.com/cgi-bin/emotion_cgi_msgdetail_v6?${query}`,
      { referer: `https://user.qzone.qq.com/${uin}` },
    )
    const data = jsonFromBody(text)
    session.assertResponse(data, 'msgdetail')
    if (String(data.tid || '') !== tid) throw new Error('QZone 返回的 tid 与请求不一致')
    return mapDetail(data)
  }

  /** @param {Record<string, unknown>} [params] */
  async function getFeeds(params = {}) {
    const cred = await session.credential()
    const query = new URLSearchParams({
      uin: cred.uin,
      scope: '0',
      view: '1',
      gid: '',
      flag: '1',
      filter: 'all',
      applist: 'all',
      refresh: '0',
      firstGetGroup: '0',
      mixnocache: '0',
      scene: '0',
      sidomain: 'qzonestyle.gtimg.cn',
      count: String(positiveInt(params.count, 15, 50)),
      g_tk: cred.bkn,
      callback: '_preloadCallback',
      format: 'jsonp',
      useutf8: '1',
      outputhtmlfeed: '1',
      usertime: String(Date.now()),
      rd: String(Math.random()),
      windowId: String(Math.random()),
    })
    const text = await session.requestText(
      `https://h5.qzone.qq.com/proxy/domain/ic2.qzone.qq.com/cgi-bin/feeds/feeds3_html_more?${query}`,
    )
    const data = parseJsLiteral(text)
    session.assertResponse(data, 'feeds')
    return mapFeeds(data)
  }

  /**
   * @param {QzoneCredential} cred
   * @param {unknown} base64
   * @param {string} hostUin
   */
  async function uploadImage(cred, base64, hostUin) {
    const image = normalizeUploadImage(base64)
    const data = await postFormJson(
      `https://up.qzone.qq.com/cgi-bin/upload/cgi_upload_image?g_tk=${cred.bkn}`,
      {
        filename: 'filename',
        uin: hostUin,
        skey: cred.jar.skey || '',
        zzpaneluin: hostUin,
        p_uin: hostUin,
        p_skey: cred.jar.p_skey || '',
        uploadtype: '1',
        albumtype: '7',
        exttype: '0',
        refer: 'shuoshuo',
        output_type: 'jsonhtml',
        charset: 'utf-8',
        output_charset: 'utf-8',
        upload_hd: '1',
        hd_width: '2048',
        hd_height: '10000',
        hd_quality: '96',
        backUrls: `http://upbak.photo.qzone.qq.com/cgi-bin/upload/cgi_upload_image,http://119.147.64.75/cgi-bin/upload/cgi_upload_image&url=https://up.qzone.qq.com/cgi-bin/upload/cgi_upload_image?g_tk=${cred.bkn}`,
        base64: '1',
        jsonhtml_callback: 'callback',
        picfile: image,
        qzreferrer: `https://user.qzone.qq.com/${hostUin}/main`,
      },
      `https://user.qzone.qq.com/${hostUin}/main`,
    )
    session.assertResponse(data, 'upload')
    const info = data.data && typeof data.data === 'object' ? /** @type {JsonRecord} */ (data.data) : null
    if (!info?.albumid || !info?.lloc || !info?.url) throw new Error('QZone 图片上传响应缺少必要字段')
    const { albumid, lloc, url, type = 0, height = 0, width = 0 } = info
    return { richval: `,${albumid},${lloc},${lloc},${type},${height},${width},,${height},${width}`, url: String(url) }
  }

  /** @param {Record<string, unknown>} [params] */
  async function sendMessage(params = {}) {
    const cred = await session.credential()
    const content = String(params.content || '').trim()
    if (!content) throw new Error('send_qzone_msg 内容为空')
    const right = ugcRight(params.ugc_right)
    const targets = targetUins(params.target_uins)
    const images = Array.isArray(params.images) ? params.images : []
    /** @type {string[]} */
    const richvals = []
    for (const image of images) richvals.push((await uploadImage(cred, image, cred.uin)).richval)
    /** @type {Record<string, string>} */
    const fields = {
      syn_tweet_verson: '1',
      paramstr: '1',
      pic_template: '',
      richtype: richvals.length ? '1' : '',
      richval: richvals.join('\t'),
      special_url: '',
      subrichtype: '',
      con: content,
      feedversion: '1',
      ver: '1',
      ugc_right: String(right),
      to_sign: '0',
      who: '1',
      hostuin: cred.uin,
      code_version: '1',
      format: 'json',
      qzreferrer: `https://user.qzone.qq.com/${cred.uin}`,
    }
    if ((right === 16 || right === 128) && targets) fields.allow_uins = targets
    const data = await postFormJson(
      `https://h5.qzone.qq.com/proxy/domain/taotao.qzone.qq.com/cgi-bin/emotion_cgi_publish_v6?g_tk=${cred.bkn}`,
      fields,
      `https://user.qzone.qq.com/${cred.uin}`,
    )
    session.assertResponse(data, 'publish')
    const tid = data.t1_tid ?? data.tid
    if (!tid) throw new Error('发表说说失败：响应缺少 tid')
    return { tid: String(tid), time: Number(data.t1_time ?? data.now ?? 0) }
  }

  /** @param {Record<string, unknown>} [params] */
  async function deleteMessage(params = {}) {
    const cred = await session.credential()
    const tid = String(params.tid || '').trim()
    if (!tid) throw new Error('delete_qzone_msg 缺少 tid')
    const data = await postFormJson(
      `https://h5.qzone.qq.com/proxy/domain/taotao.qzone.qq.com/cgi-bin/emotion_cgi_delete_v6?g_tk=${cred.bkn}`,
      {
        hostuin: cred.uin,
        tid,
        t1_source: '1',
        code_version: '1',
        format: 'fs',
        qzreferrer: `https://user.qzone.qq.com/${cred.uin}`,
      },
      `https://user.qzone.qq.com/${cred.uin}`,
    )
    session.assertResponse(data, 'delete')
    return {}
  }

  /**
   * @param {Record<string, unknown>} [params]
   * @param {boolean} [like]
   */
  async function likeMessage(params = {}, like = true) {
    const cred = await session.credential()
    const tid = String(params.tid || '').trim()
    if (!tid) throw new Error(`${like ? 'like_qzone' : 'unlike_qzone'} 缺少 tid`)
    const target = normalizeUin(params.target_uin || cred.uin)
    const unikey = `http://user.qzone.qq.com/${target}/mood/${tid}`
    const cgi = like ? 'internal_dolike_app' : 'internal_unlike_app'
    const data = await postFormJson(
      `https://h5.qzone.qq.com/proxy/domain/w.qzone.qq.com/cgi-bin/likes/${cgi}?g_tk=${cred.bkn}`,
      {
        qzreferrer: `https://user.qzone.qq.com/${cred.uin}`,
        opuin: cred.uin,
        unikey,
        curkey: unikey,
        appid: '311',
        typeid: '0',
        abstime: String(Number(params.abstime) || 0),
        fid: tid,
        from: '1',
        active: '0',
        fupdate: '1',
        format: 'json',
      },
      `https://user.qzone.qq.com/${cred.uin}`,
    )
    session.assertResponse(data, like ? 'like' : 'unlike')
    return {}
  }

  /** @param {Record<string, unknown>} [params] */
  async function commentMessage(params = {}) {
    const cred = await session.credential()
    const tid = String(params.tid || '').trim()
    const content = String(params.content || '').trim()
    if (!tid || !content) throw new Error('comment_qzone 缺少 tid 或 content')
    const host = normalizeUin(params.target_uin || cred.uin)
    const data = await postFormJson(
      `https://h5.qzone.qq.com/proxy/domain/taotao.qzone.qq.com/cgi-bin/emotion_cgi_re_feeds?g_tk=${cred.bkn}`,
      {
        qzreferrer: `https://user.qzone.qq.com/${cred.uin}`,
        inCharset: 'utf-8',
        outCharset: 'utf-8',
        hostUin: host,
        format: 'json',
        ref: 'feeds',
        topicId: `${host}_${tid}__1`,
        feedsType: '100',
        private: '0',
        paramstr: '1',
        richtype: '',
        richval: '',
        isSignIn: '',
        uin: cred.uin,
        content,
        plat: 'qzone',
        source: 'ic',
        platformid: '52',
      },
      `https://user.qzone.qq.com/${cred.uin}`,
    )
    session.assertResponse(data, 'comment')
    const commentId = data.commentid ?? data.commentId
    return { comment_id: commentId ? String(commentId) : '' }
  }

  return {
    getList,
    getDetail,
    getFeeds,
    sendMessage,
    deleteMessage,
    likeMessage,
    commentMessage,
  }
}
