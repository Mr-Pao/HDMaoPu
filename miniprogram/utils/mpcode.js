import api from "./cloudApi";
import { signCosUrl } from "../utils/common";

// 生成小程序码
// silent：不弹「生成小程序码失败」toast（喵 ID 卡自己有降级，不打扰用户）
async function generateMpCode(cat, silent) {
    // 如果有就不用再生成了
    if (cat.mpcode) {
        return cat.mpcode;
    }

    try {
        // 如果目前没有，那就先生成一个
        var res = await api.getMpCode({
            _id: cat._id,
            scene: 'toC=' + cat._no,
            page: 'pages/genealogy/genealogy',
            width: 500,
        });
        // 云函数失败时会返回 { ok: false, errMsg }，不是字符串，不能拿去签名
        if (typeof res !== 'string' || !res) {
            throw new Error((res && res.errMsg) || '生成小程序码失败');
        }
        res = await signCosUrl(res);
        cat.mpcode = res;
        return cat.mpcode;
    } catch (err) {
        if (!silent) {
            wx.showToast({
                title: '生成小程序码失败',
                icon: 'none'
            });
        }
        throw err;
    }
}

// 展示
async function showMpcode(cat) {
    try {
        const mpcode = await generateMpCode(cat);
        console.log(mpcode);
        wx.previewImage({
            urls: [await signCosUrl(mpcode)],
        });
    } catch (err) {
        console.log(err);
    }
}

export {
    generateMpCode, showMpcode
}