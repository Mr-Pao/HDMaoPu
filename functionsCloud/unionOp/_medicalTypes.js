// 医疗记录类型：疫苗 / 绝育 / 就诊 / 驱虫 / 伤病 / 其他。
//
// 这里是唯一一份清单，medicalOp（写入校验）、新猫申请（建档时批量落库）、
// 审核页展示都读它。前端 miniprogram/utils/medical.js 的 MEDICAL_TYPES
// 多带一个中文名，key 必须与这里逐个对齐，否则申请里的记录会被判无效丢掉。
const MEDICAL_TYPES = ['vaccine', 'sterilize', 'clinic', 'deworm', 'injury', 'other']

// 默认标题：医疗记录编辑弹窗在用户没填标题时也用这一套
const MEDICAL_TYPE_NAMES = {
    vaccine: '疫苗',
    sterilize: '绝育',
    clinic: '就诊',
    deworm: '驱虫',
    injury: '伤病',
    other: '其他',
}

module.exports = { MEDICAL_TYPES, MEDICAL_TYPE_NAMES }
