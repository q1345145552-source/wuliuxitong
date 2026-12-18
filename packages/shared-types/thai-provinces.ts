/**
 * 泰国 77 个府（76 个府 + 曼谷）（第 99 轮 尾货客户上传，老板 2026-12-18 定：客户上传的尾货写「货在泰国哪个府」）。
 * 后台接口、后台页面、网站客户后台、App、测试共用这一份，别各写一份。
 *
 * key = 稳定键（存进 clearance_products.location_province；迁移里的 CHECK 逐个列了这 77 个键，改这里要同步改迁移）。
 * ⚠️ 顺序就是各处下拉框显示的顺序：曼谷排第一，其余按英文名字母排。
 */
export interface ThaiProvince { key: string; th: string; en: string }

export const THAI_PROVINCES: readonly ThaiProvince[] = [
  { key: "bangkok", th: "กรุงเทพมหานคร", en: "Bangkok" },
  { key: "amnat_charoen", th: "อำนาจเจริญ", en: "Amnat Charoen" },
  { key: "ang_thong", th: "อ่างทอง", en: "Ang Thong" },
  { key: "bueng_kan", th: "บึงกาฬ", en: "Bueng Kan" },
  { key: "buriram", th: "บุรีรัมย์", en: "Buriram" },
  { key: "chachoengsao", th: "ฉะเชิงเทรา", en: "Chachoengsao" },
  { key: "chai_nat", th: "ชัยนาท", en: "Chai Nat" },
  { key: "chaiyaphum", th: "ชัยภูมิ", en: "Chaiyaphum" },
  { key: "chanthaburi", th: "จันทบุรี", en: "Chanthaburi" },
  { key: "chiang_mai", th: "เชียงใหม่", en: "Chiang Mai" },
  { key: "chiang_rai", th: "เชียงราย", en: "Chiang Rai" },
  { key: "chonburi", th: "ชลบุรี", en: "Chonburi" },
  { key: "chumphon", th: "ชุมพร", en: "Chumphon" },
  { key: "kalasin", th: "กาฬสินธุ์", en: "Kalasin" },
  { key: "kamphaeng_phet", th: "กำแพงเพชร", en: "Kamphaeng Phet" },
  { key: "kanchanaburi", th: "กาญจนบุรี", en: "Kanchanaburi" },
  { key: "khon_kaen", th: "ขอนแก่น", en: "Khon Kaen" },
  { key: "krabi", th: "กระบี่", en: "Krabi" },
  { key: "lampang", th: "ลำปาง", en: "Lampang" },
  { key: "lamphun", th: "ลำพูน", en: "Lamphun" },
  { key: "loei", th: "เลย", en: "Loei" },
  { key: "lopburi", th: "ลพบุรี", en: "Lopburi" },
  { key: "mae_hong_son", th: "แม่ฮ่องสอน", en: "Mae Hong Son" },
  { key: "maha_sarakham", th: "มหาสารคาม", en: "Maha Sarakham" },
  { key: "mukdahan", th: "มุกดาหาร", en: "Mukdahan" },
  { key: "nakhon_nayok", th: "นครนายก", en: "Nakhon Nayok" },
  { key: "nakhon_pathom", th: "นครปฐม", en: "Nakhon Pathom" },
  { key: "nakhon_phanom", th: "นครพนม", en: "Nakhon Phanom" },
  { key: "nakhon_ratchasima", th: "นครราชสีมา", en: "Nakhon Ratchasima" },
  { key: "nakhon_sawan", th: "นครสวรรค์", en: "Nakhon Sawan" },
  { key: "nakhon_si_thammarat", th: "นครศรีธรรมราช", en: "Nakhon Si Thammarat" },
  { key: "nan", th: "น่าน", en: "Nan" },
  { key: "narathiwat", th: "นราธิวาส", en: "Narathiwat" },
  { key: "nong_bua_lamphu", th: "หนองบัวลำภู", en: "Nong Bua Lamphu" },
  { key: "nong_khai", th: "หนองคาย", en: "Nong Khai" },
  { key: "nonthaburi", th: "นนทบุรี", en: "Nonthaburi" },
  { key: "pathum_thani", th: "ปทุมธานี", en: "Pathum Thani" },
  { key: "pattani", th: "ปัตตานี", en: "Pattani" },
  { key: "phang_nga", th: "พังงา", en: "Phang Nga" },
  { key: "phatthalung", th: "พัทลุง", en: "Phatthalung" },
  { key: "phayao", th: "พะเยา", en: "Phayao" },
  { key: "phetchabun", th: "เพชรบูรณ์", en: "Phetchabun" },
  { key: "phetchaburi", th: "เพชรบุรี", en: "Phetchaburi" },
  { key: "phichit", th: "พิจิตร", en: "Phichit" },
  { key: "phitsanulok", th: "พิษณุโลก", en: "Phitsanulok" },
  { key: "phra_nakhon_si_ayutthaya", th: "พระนครศรีอยุธยา", en: "Phra Nakhon Si Ayutthaya" },
  { key: "phrae", th: "แพร่", en: "Phrae" },
  { key: "phuket", th: "ภูเก็ต", en: "Phuket" },
  { key: "prachinburi", th: "ปราจีนบุรี", en: "Prachinburi" },
  { key: "prachuap_khiri_khan", th: "ประจวบคีรีขันธ์", en: "Prachuap Khiri Khan" },
  { key: "ranong", th: "ระนอง", en: "Ranong" },
  { key: "ratchaburi", th: "ราชบุรี", en: "Ratchaburi" },
  { key: "rayong", th: "ระยอง", en: "Rayong" },
  { key: "roi_et", th: "ร้อยเอ็ด", en: "Roi Et" },
  { key: "sa_kaeo", th: "สระแก้ว", en: "Sa Kaeo" },
  { key: "sakon_nakhon", th: "สกลนคร", en: "Sakon Nakhon" },
  { key: "samut_prakan", th: "สมุทรปราการ", en: "Samut Prakan" },
  { key: "samut_sakhon", th: "สมุทรสาคร", en: "Samut Sakhon" },
  { key: "samut_songkhram", th: "สมุทรสงคราม", en: "Samut Songkhram" },
  { key: "saraburi", th: "สระบุรี", en: "Saraburi" },
  { key: "satun", th: "สตูล", en: "Satun" },
  { key: "sing_buri", th: "สิงห์บุรี", en: "Sing Buri" },
  { key: "sisaket", th: "ศรีสะเกษ", en: "Sisaket" },
  { key: "songkhla", th: "สงขลา", en: "Songkhla" },
  { key: "sukhothai", th: "สุโขทัย", en: "Sukhothai" },
  { key: "suphan_buri", th: "สุพรรณบุรี", en: "Suphan Buri" },
  { key: "surat_thani", th: "สุราษฎร์ธานี", en: "Surat Thani" },
  { key: "surin", th: "สุรินทร์", en: "Surin" },
  { key: "tak", th: "ตาก", en: "Tak" },
  { key: "trang", th: "ตรัง", en: "Trang" },
  { key: "trat", th: "ตราด", en: "Trat" },
  { key: "ubon_ratchathani", th: "อุบลราชธานี", en: "Ubon Ratchathani" },
  { key: "udon_thani", th: "อุดรธานี", en: "Udon Thani" },
  { key: "uthai_thani", th: "อุทัยธานี", en: "Uthai Thani" },
  { key: "uttaradit", th: "อุตรดิตถ์", en: "Uttaradit" },
  { key: "yala", th: "ยะลา", en: "Yala" },
  { key: "yasothon", th: "ยโสธร", en: "Yasothon" },
];

export const THAI_PROVINCE_KEYS: readonly string[] = THAI_PROVINCES.map((p) => p.key);

const BY_KEY = new Map(THAI_PROVINCES.map((p) => [p.key, p]));

export function isThaiProvinceKey(v: unknown): v is string {
  return typeof v === "string" && BY_KEY.has(v);
}

export function thaiProvinceOf(key: string | null | undefined): ThaiProvince | null {
  return key ? BY_KEY.get(key) ?? null : null;
}
