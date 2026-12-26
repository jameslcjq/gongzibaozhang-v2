import { checkArchiveArithmetic } from './archiveArithmetic'
/**
 * 江苏宿迁/沭阳事业单位官方多版本工资标准库（2018 / 2021 / 2024，含 2025 沿用口径）与 OCR 自动交叉校准引擎。
 *
 * 覆盖四套权威标准：
 *   1. 基本工资（岗位工资 + 1~65 薪级工资）：管理、职员、专技（普事未提10%）、专技（高中/中小学提10%见分进元）、义教（江苏单列事业义教标准）、工人（1~40薪级）；
 *   2. 沭阳现行津补贴（2022.01 起）：义务教育（义教津贴 5 档 + 义教补贴 985）与普通事业（岗位津贴 5 档 + 生活补贴 830）；
 *   3. 新进试用期与定级标准（2021 / 2024）；
 *   4. OCR 行级自动校准：岗位等级↔岗位工资、薪级↔薪级工资、津补贴合法档位、行内算式钩稽（小计 / 月增资）。
 *
 * 纯函数与静态只读标准表，不碰数据库、文件系统或 Electron。
 */

import {
  getExtendedAllowedGradeSalaries,
  getExtendedAllowedPostAllowances,
  getExtendedAllowedPostSalaries,
  normalizeExtendedPostLevel,
  OFFICIAL_EXTENDED_GRADE_MATRICES,
  OFFICIAL_EXTENDED_POST_SALARIES,
  parseExtendedLevelAndStep,
  SHUYANG_EXTENDED_LIVING_SUBSIDIES,
  SHUYANG_EXTENDED_POST_ALLOWANCES,
  type ExtendedSalaryTrackKey,
  type ExtendedStandardVersion
} from './officialSalaryStandardsExtended'

export {
  getExtendedAllowedGradeSalaries,
  getExtendedAllowedPostAllowances,
  getExtendedAllowedPostSalaries,
  normalizeExtendedPostLevel,
  OFFICIAL_EXTENDED_GRADE_MATRICES,
  OFFICIAL_EXTENDED_POST_SALARIES,
  parseExtendedLevelAndStep,
  SHUYANG_EXTENDED_LIVING_SUBSIDIES,
  SHUYANG_EXTENDED_POST_ALLOWANCES,
  type ExtendedSalaryTrackKey,
  type ExtendedStandardVersion
}

export type SalaryStandardVersion = '2018' | '2021' | '2024'
export type SalaryTrackKey = 'tech' | 'compulsory' | 'mgmt' | 'staff' | 'worker'

export type SalaryTrackStandard = {
  posts: Record<string, number>
  gradeRanges: Record<string, string>
  /** 1-indexed 薪级数组（grades[0] 为 1 级）。 */
  grades: number[]
}

export const OFFICIAL_BASIC_SALARY_STANDARDS: Record<
  SalaryStandardVersion,
  Record<SalaryTrackKey, SalaryTrackStandard>
> = {
  "2018": {
    "tech": {
      "posts": {
        "专技1级": 6010,
        "专技2级": 4650,
        "专技3级": 4110,
        "专技4级": 3530,
        "专技5级": 3070,
        "专技6级": 2710,
        "专技7级": 2500,
        "专技8级": 2200,
        "专技9级": 1960,
        "专技10级": 1810,
        "专技11级": 1640,
        "专技12级": 1620,
        "专技13级": 1510
      },
      "gradeRanges": {
        "专技1级": "39-65",
        "专技2级": "25-65",
        "专技3级": "25-65",
        "专技4级": "25-65",
        "专技5级": "16-65",
        "专技6级": "16-65",
        "专技7级": "16-65",
        "专技8级": "9-65",
        "专技9级": "9-65",
        "专技10级": "9-65",
        "专技11级": "5-65",
        "专技12级": "5-65",
        "专技13级": "1-65"
      },
      "grades": [
        260,
        286,
        312,
        338,
        369,
        400,
        436,
        472,
        513,
        554,
        600,
        646,
        692,
        746,
        800,
        860,
        920,
        986,
        1052,
        1126,
        1200,
        1274,
        1356,
        1438,
        1520,
        1610,
        1700,
        1790,
        1880,
        1979,
        2078,
        2177,
        2276,
        2385,
        2494,
        2603,
        2712,
        2821,
        2930,
        3049,
        3168,
        3287,
        3406,
        3535,
        3664,
        3793,
        3934,
        4075,
        4216,
        4357,
        4498,
        4655,
        4812,
        4969,
        5142,
        5315,
        5498,
        5681,
        5874,
        6067,
        6276,
        6485,
        6714,
        6943,
        7204
      ]
    },
    "compulsory": {
      "posts": {
        "专技1级": 6665,
        "专技2级": 5157,
        "专技3级": 4558,
        "专技4级": 3915,
        "专技5级": 3405,
        "专技6级": 3005,
        "专技7级": 2773,
        "专技8级": 2440,
        "专技9级": 2174,
        "专技10级": 2007,
        "专技11级": 1819,
        "专技12级": 1797,
        "专技13级": 1675
      },
      "gradeRanges": {
        "专技1级": "39-65",
        "专技2级": "25-65",
        "专技3级": "25-65",
        "专技4级": "25-65",
        "专技5级": "16-65",
        "专技6级": "16-65",
        "专技7级": "16-65",
        "专技8级": "9-65",
        "专技9级": "9-65",
        "专技10级": "9-65",
        "专技11级": "5-65",
        "专技12级": "5-65",
        "专技13级": "1-65"
      },
      "grades": [
        288,
        317,
        346,
        375,
        409,
        444,
        484,
        523,
        569,
        614,
        665,
        716,
        767,
        827,
        887,
        954,
        1020,
        1093,
        1167,
        1249,
        1331,
        1413,
        1504,
        1595,
        1686,
        1785,
        1885,
        1985,
        2085,
        2195,
        2305,
        2414,
        2524,
        2645,
        2766,
        2887,
        3008,
        3128,
        3249,
        3381,
        3513,
        3645,
        3777,
        3920,
        4063,
        4206,
        4363,
        4519,
        4676,
        4832,
        4988,
        5162,
        5337,
        5511,
        5702,
        5894,
        6097,
        6300,
        6514,
        6728,
        6960,
        7192,
        7446,
        7700,
        7989
      ]
    },
    "mgmt": {
      "posts": {
        "管理1级": 5910,
        "管理2级": 4780,
        "管理3级": 3960,
        "管理4级": 3360,
        "管理5级": 2780,
        "管理6级": 2360,
        "管理7级": 2070,
        "管理8级": 1840,
        "管理9级": 1620,
        "管理10级": 1510
      },
      "gradeRanges": {
        "管理1级": "46-65",
        "管理2级": "39-65",
        "管理3级": "31-65",
        "管理4级": "26-65",
        "管理5级": "21-65",
        "管理6级": "17-65",
        "管理7级": "12-65",
        "管理8级": "8-65",
        "管理9级": "4-65",
        "管理10级": "1-65"
      },
      "grades": [
        260,
        286,
        312,
        338,
        369,
        400,
        436,
        472,
        513,
        554,
        600,
        646,
        692,
        746,
        800,
        860,
        920,
        986,
        1052,
        1126,
        1200,
        1274,
        1356,
        1438,
        1520,
        1610,
        1700,
        1790,
        1880,
        1979,
        2078,
        2177,
        2276,
        2385,
        2494,
        2603,
        2712,
        2821,
        2930,
        3049,
        3168,
        3287,
        3406,
        3535,
        3664,
        3793,
        3934,
        4075,
        4216,
        4357,
        4498,
        4655,
        4812,
        4969,
        5142,
        5315,
        5498,
        5681,
        5874,
        6067,
        6276,
        6485,
        6714,
        6943,
        7204
      ]
    },
    "staff": {
      "posts": {
        "五级职员": 2645,
        "六级职员": 2265,
        "七级职员": 2000,
        "八级职员": 1780,
        "九级职员": 1580,
        "十级职员": 1500
      },
      "gradeRanges": {
        "五级职员": "21-65",
        "六级职员": "17-65",
        "七级职员": "12-65",
        "八级职员": "8-65",
        "九级职员": "4-65",
        "十级职员": "1-65"
      },
      "grades": [
        260,
        286,
        312,
        338,
        369,
        400,
        436,
        472,
        513,
        554,
        600,
        646,
        692,
        746,
        800,
        860,
        920,
        986,
        1052,
        1126,
        1200,
        1274,
        1356,
        1438,
        1520,
        1610,
        1700,
        1790,
        1880,
        1979,
        2078,
        2177,
        2276,
        2385,
        2494,
        2603,
        2712,
        2821,
        2930,
        3049,
        3168,
        3287,
        3406,
        3535,
        3664,
        3793,
        3934,
        4075,
        4216,
        4357,
        4498,
        4655,
        4812,
        4969,
        5142,
        5315,
        5498,
        5681,
        5874,
        6067,
        6276,
        6485,
        6714,
        6943,
        7204
      ]
    },
    "worker": {
      "posts": {
        "技工1级": 2250,
        "技工2级": 1900,
        "技工3级": 1690,
        "技工4级": 1590,
        "技工5级": 1500,
        "事业普工": 1480
      },
      "gradeRanges": {
        "技工1级": "26-40",
        "技工2级": "20-40",
        "技工3级": "14-40",
        "技工4级": "8-40",
        "技工5级": "2-40",
        "事业普工": "1-40"
      },
      "grades": [
        225,
        248,
        271,
        297,
        323,
        352,
        381,
        410,
        442,
        474,
        509,
        544,
        582,
        620,
        661,
        702,
        746,
        790,
        838,
        886,
        938,
        990,
        1048,
        1106,
        1170,
        1234,
        1298,
        1362,
        1426,
        1496,
        1566,
        1636,
        1706,
        1776,
        1846,
        1922,
        1998,
        2074,
        2150,
        2232
      ]
    }
  },
  "2021": {
    "tech": {
      "posts": {
        "专技1级": 6770,
        "专技2级": 5370,
        "专技3级": 4660,
        "专技4级": 4080,
        "专技5级": 3420,
        "专技6级": 2950,
        "专技7级": 2740,
        "专技8级": 2370,
        "专技9级": 2130,
        "专技10级": 1940,
        "专技11级": 1740,
        "专技12级": 1720,
        "专技13级": 1585
      },
      "gradeRanges": {
        "专技1级": "39-65",
        "专技2级": "25-65",
        "专技3级": "25-65",
        "专技4级": "25-65",
        "专技5级": "16-65",
        "专技6级": "16-65",
        "专技7级": "16-65",
        "专技8级": "9-65",
        "专技9级": "9-65",
        "专技10级": "9-65",
        "专技11级": "5-65",
        "专技12级": "5-65",
        "专技13级": "1-65"
      },
      "grades": [
        335,
        365,
        395,
        425,
        459,
        493,
        530,
        567,
        614,
        661,
        713,
        765,
        822,
        879,
        941,
        1003,
        1070,
        1137,
        1209,
        1283,
        1357,
        1434,
        1516,
        1598,
        1680,
        1770,
        1860,
        1950,
        2040,
        2139,
        2238,
        2337,
        2436,
        2545,
        2654,
        2763,
        2875,
        2987,
        3099,
        3218,
        3337,
        3456,
        3575,
        3704,
        3833,
        3962,
        4103,
        4244,
        4385,
        4526,
        4667,
        4855,
        5043,
        5231,
        5419,
        5632,
        5845,
        6058,
        6271,
        6484,
        6750,
        7016,
        7282,
        7548,
        7814
      ]
    },
    "compulsory": {
      "posts": {
        "专技1级": 7501,
        "专技2级": 5949,
        "专技3级": 5163,
        "专技4级": 4520,
        "专技5级": 3790,
        "专技6级": 3269,
        "专技7级": 3037,
        "专技8级": 2627,
        "专技9级": 2361,
        "专技10级": 2150,
        "专技11级": 1929,
        "专技12级": 1907,
        "专技13级": 1758
      },
      "gradeRanges": {
        "专技1级": "39-65",
        "专技2级": "25-65",
        "专技3级": "25-65",
        "专技4级": "25-65",
        "专技5级": "16-65",
        "专技6级": "16-65",
        "专技7级": "16-65",
        "专技8级": "9-65",
        "专技9级": "9-65",
        "专技10级": "9-65",
        "专技11级": "5-65",
        "专技12级": "5-65",
        "专技13级": "1-65"
      },
      "grades": [
        371,
        404,
        438,
        471,
        508,
        546,
        587,
        628,
        680,
        732,
        789,
        847,
        910,
        973,
        1042,
        1111,
        1185,
        1259,
        1340,
        1421,
        1504,
        1589,
        1680,
        1771,
        1862,
        1961,
        2061,
        2161,
        2261,
        2371,
        2481,
        2590,
        2700,
        2821,
        2942,
        3063,
        3188,
        3311,
        3435,
        3567,
        3699,
        3831,
        3963,
        4105,
        4249,
        4392,
        4549,
        4704,
        4862,
        5018,
        5174,
        5382,
        5591,
        5799,
        6007,
        6242,
        6479,
        6715,
        6951,
        7186,
        7481,
        7776,
        8071,
        8366,
        8660
      ]
    },
    "mgmt": {
      "posts": {
        "管理1级": 6670,
        "管理2级": 5540,
        "管理3级": 4555,
        "管理4级": 3840,
        "管理5级": 3120,
        "管理6级": 2600,
        "管理7级": 2240,
        "管理8级": 1960,
        "管理9级": 1720,
        "管理10级": 1585
      },
      "gradeRanges": {
        "管理1级": "46-65",
        "管理2级": "39-65",
        "管理3级": "31-65",
        "管理4级": "26-65",
        "管理5级": "21-65",
        "管理6级": "17-65",
        "管理7级": "12-65",
        "管理8级": "8-65",
        "管理9级": "4-65",
        "管理10级": "1-65"
      },
      "grades": [
        335,
        365,
        395,
        425,
        459,
        493,
        530,
        567,
        614,
        661,
        713,
        765,
        822,
        879,
        941,
        1003,
        1070,
        1137,
        1209,
        1283,
        1357,
        1434,
        1516,
        1598,
        1680,
        1770,
        1860,
        1950,
        2040,
        2139,
        2238,
        2337,
        2436,
        2545,
        2654,
        2763,
        2875,
        2987,
        3099,
        3218,
        3337,
        3456,
        3575,
        3704,
        3833,
        3962,
        4103,
        4244,
        4385,
        4526,
        4667,
        4855,
        5043,
        5231,
        5419,
        5632,
        5845,
        6058,
        6271,
        6484,
        6750,
        7016,
        7282,
        7548,
        7814
      ]
    },
    "staff": {
      "posts": {
        "五级职员": 2970,
        "六级职员": 2495,
        "七级职员": 2165,
        "八级职员": 1895,
        "九级职员": 1680,
        "十级职员": 1575
      },
      "gradeRanges": {
        "五级职员": "21-65",
        "六级职员": "17-65",
        "七级职员": "12-65",
        "八级职员": "8-65",
        "九级职员": "4-65",
        "十级职员": "1-65"
      },
      "grades": [
        335,
        365,
        395,
        425,
        459,
        493,
        530,
        567,
        614,
        661,
        713,
        765,
        822,
        879,
        941,
        1003,
        1070,
        1137,
        1209,
        1283,
        1357,
        1434,
        1516,
        1598,
        1680,
        1770,
        1860,
        1950,
        2040,
        2139,
        2238,
        2337,
        2436,
        2545,
        2654,
        2763,
        2875,
        2987,
        3099,
        3218,
        3337,
        3456,
        3575,
        3704,
        3833,
        3962,
        4103,
        4244,
        4385,
        4526,
        4667,
        4855,
        5043,
        5231,
        5419,
        5632,
        5845,
        6058,
        6271,
        6484,
        6750,
        7016,
        7282,
        7548,
        7814
      ]
    },
    "worker": {
      "posts": {
        "技工1级": 2530,
        "技工2级": 2040,
        "技工3级": 1780,
        "技工4级": 1680,
        "技工5级": 1580,
        "事业普工": 1560
      },
      "gradeRanges": {
        "技工1级": "26-40",
        "技工2级": "20-40",
        "技工3级": "14-40",
        "技工4级": "8-40",
        "技工5级": "2-40",
        "事业普工": "1-40"
      },
      "grades": [
        275,
        302,
        329,
        359,
        389,
        422,
        455,
        488,
        524,
        560,
        599,
        638,
        680,
        722,
        767,
        812,
        860,
        908,
        960,
        1012,
        1069,
        1126,
        1188,
        1250,
        1317,
        1384,
        1451,
        1518,
        1585,
        1657,
        1729,
        1801,
        1878,
        1955,
        2032,
        2114,
        2196,
        2278,
        2360,
        2447
      ]
    }
  },
  "2024": {
    "tech": {
      "posts": {
        "专技1级": 7530,
        "专技2级": 6070,
        "专技3级": 5220,
        "专技4级": 4640,
        "专技5级": 3810,
        "专技6级": 3260,
        "专技7级": 3030,
        "专技8级": 2650,
        "专技9级": 2410,
        "专技10级": 2185,
        "专技11级": 1950,
        "专技12级": 1925,
        "专技13级": 1765
      },
      "gradeRanges": {
        "专技1级": "39-65",
        "专技2级": "25-65",
        "专技3级": "25-65",
        "专技4级": "25-65",
        "专技5级": "16-65",
        "专技6级": "16-65",
        "专技7级": "16-65",
        "专技8级": "9-65",
        "专技9级": "9-65",
        "专技10级": "9-65",
        "专技11级": "5-65",
        "专技12级": "5-65",
        "专技13级": "1-65"
      },
      "grades": [
        375,
        407,
        439,
        471,
        512,
        553,
        596,
        639,
        692,
        745,
        804,
        863,
        934,
        1005,
        1087,
        1169,
        1251,
        1339,
        1427,
        1515,
        1603,
        1696,
        1789,
        1882,
        1975,
        2075,
        2175,
        2275,
        2375,
        2475,
        2582,
        2689,
        2796,
        2911,
        3026,
        3141,
        3266,
        3391,
        3516,
        3641,
        3781,
        3921,
        4061,
        4201,
        4341,
        4481,
        4631,
        4781,
        4931,
        5081,
        5231,
        5441,
        5651,
        5861,
        6071,
        6307,
        6543,
        6779,
        7015,
        7251,
        7540,
        7829,
        8118,
        8407,
        8696
      ]
    },
    "compulsory": {
      "posts": {
        "专技1级": 8337,
        "专技2级": 6719,
        "专技3级": 5779,
        "专技4级": 5136,
        "专技5级": 4219,
        "专技6级": 3610,
        "专技7级": 3356,
        "专技8级": 2935,
        "专技9级": 2669,
        "专技10级": 2420,
        "专技11级": 2160,
        "专技12级": 2133,
        "专技13级": 1956
      },
      "gradeRanges": {
        "专技1级": "39-65",
        "专技2级": "25-65",
        "专技3级": "25-65",
        "专技4级": "25-65",
        "专技5级": "16-65",
        "专技6级": "16-65",
        "专技7级": "16-65",
        "专技8级": "9-65",
        "专技9级": "9-65",
        "专技10级": "9-65",
        "专技11级": "5-65",
        "专技12级": "5-65",
        "专技13级": "1-65"
      },
      "grades": [
        415,
        450,
        486,
        521,
        566,
        612,
        660,
        707,
        766,
        825,
        889,
        954,
        1033,
        1112,
        1203,
        1294,
        1384,
        1481,
        1580,
        1677,
        1774,
        1878,
        1980,
        2083,
        2187,
        2297,
        2408,
        2519,
        2630,
        2741,
        2859,
        2977,
        3096,
        3223,
        3352,
        3479,
        3618,
        3755,
        3894,
        4032,
        4187,
        4342,
        4497,
        4652,
        4808,
        4963,
        5130,
        5295,
        5462,
        5628,
        5794,
        6026,
        6260,
        6492,
        6724,
        6985,
        7246,
        7508,
        7770,
        8030,
        8350,
        8670,
        8991,
        9311,
        9631
      ]
    },
    "mgmt": {
      "posts": {
        "管理1级": 7430,
        "管理2级": 6300,
        "管理3级": 5125,
        "管理4级": 4345,
        "管理5级": 3455,
        "管理6级": 2880,
        "管理7级": 2520,
        "管理8级": 2200,
        "管理9级": 1925,
        "管理10级": 1765
      },
      "gradeRanges": {
        "管理1级": "46-65",
        "管理2级": "39-65",
        "管理3级": "31-65",
        "管理4级": "26-65",
        "管理5级": "21-65",
        "管理6级": "17-65",
        "管理7级": "12-65",
        "管理8级": "8-65",
        "管理9级": "4-65",
        "管理10级": "1-65"
      },
      "grades": [
        375,
        407,
        439,
        471,
        512,
        553,
        596,
        639,
        692,
        745,
        804,
        863,
        934,
        1005,
        1087,
        1169,
        1251,
        1339,
        1427,
        1515,
        1603,
        1696,
        1789,
        1882,
        1975,
        2075,
        2175,
        2275,
        2375,
        2475,
        2582,
        2689,
        2796,
        2911,
        3026,
        3141,
        3266,
        3391,
        3516,
        3641,
        3781,
        3921,
        4061,
        4201,
        4341,
        4481,
        4631,
        4781,
        4931,
        5081,
        5231,
        5441,
        5651,
        5861,
        6071,
        6307,
        6543,
        6779,
        7015,
        7251,
        7540,
        7829,
        8118,
        8407,
        8696
      ]
    },
    "staff": {
      "posts": {
        "五级职员": 3290,
        "六级职员": 2765,
        "七级职员": 2435,
        "八级职员": 2130,
        "九级职员": 1880,
        "十级职员": 1755
      },
      "gradeRanges": {
        "五级职员": "21-65",
        "六级职员": "17-65",
        "七级职员": "12-65",
        "八级职员": "8-65",
        "九级职员": "4-65",
        "十级职员": "1-65"
      },
      "grades": [
        375,
        407,
        439,
        471,
        512,
        553,
        596,
        639,
        692,
        745,
        804,
        863,
        934,
        1005,
        1087,
        1169,
        1251,
        1339,
        1427,
        1515,
        1603,
        1696,
        1789,
        1882,
        1975,
        2075,
        2175,
        2275,
        2375,
        2475,
        2582,
        2689,
        2796,
        2911,
        3026,
        3141,
        3266,
        3391,
        3516,
        3641,
        3781,
        3921,
        4061,
        4201,
        4341,
        4481,
        4631,
        4781,
        4931,
        5081,
        5231,
        5441,
        5651,
        5861,
        6071,
        6307,
        6543,
        6779,
        7015,
        7251,
        7540,
        7829,
        8118,
        8407,
        8696
      ]
    },
    "worker": {
      "posts": {
        "技工1级": 2780,
        "技工2级": 2260,
        "技工3级": 1940,
        "技工4级": 1830,
        "技工5级": 1730,
        "事业普工": 1710
      },
      "gradeRanges": {
        "技工1级": "26-40",
        "技工2级": "20-40",
        "技工3级": "14-40",
        "技工4级": "8-40",
        "技工5级": "2-40",
        "事业普工": "1-40"
      },
      "grades": [
        295,
        328,
        361,
        396,
        431,
        469,
        507,
        545,
        589,
        633,
        680,
        727,
        779,
        831,
        886,
        941,
        999,
        1057,
        1117,
        1177,
        1243,
        1309,
        1383,
        1457,
        1539,
        1621,
        1703,
        1785,
        1867,
        1954,
        2041,
        2128,
        2221,
        2314,
        2407,
        2503,
        2599,
        2695,
        2791,
        2890
      ]
    }
  }
}

/** 沭阳现行事业单位津补贴标准（2022.01 起，工作年限分 1 / 10 / 20 / 30 / 40 五档）。 */
export const SHUYANG_ALLOWANCE_THRESHOLDS = [1, 10, 20, 30, 40] as const

export const SHUYANG_COMPULSORY_LIVING_ALLOWANCE = 985
export const SHUYANG_GENERAL_LIVING_ALLOWANCE = 830

/** 岗位等级 → 义务教育「义教津贴」5 档（对应工龄 1 / 10 / 20 / 30 / 40 年，0 表示该档无标准）。 */
export const SHUYANG_COMPULSORY_POST_ALLOWANCE: Record<string, readonly [number, number, number, number, number]> = {
  专技2级: [0, 0, 1431, 1541, 1661],
  专技3级: [0, 0, 1360, 1470, 1590],
  专技4级: [0, 0, 1278, 1388, 1508],
  专技5级: [0, 1133, 1233, 1343, 1453],
  专技6级: [0, 1089, 1189, 1299, 1409],
  专技7级: [0, 1030, 1130, 1240, 1350],
  专技8级: [906, 986, 1076, 1176, 1276],
  专技9级: [854, 934, 1024, 1124, 1224],
  专技10级: [802, 882, 972, 1072, 1172],
  专技11级: [744, 814, 894, 984, 1084],
  专技12级: [705, 765, 835, 915, 1005],
  专技13级: [660, 710, 770, 830, 890],
  管理5级: [0, 0, 1335, 1505, 1675],
  管理6级: [0, 1071, 1211, 1371, 1551],
  管理7级: [0, 937, 1047, 1177, 1327],
  管理8级: [756, 836, 926, 1026, 1126],
  管理9级: [705, 765, 835, 915, 1005],
  管理10级: [660, 710, 770, 830, 890],
  五级职员: [0, 0, 1269, 1430, 1592],
  六级职员: [0, 1018, 1151, 1303, 1474],
  七级职员: [0, 891, 995, 1119, 1261],
  八级职员: [719, 795, 880, 975, 1070],
  九级职员: [670, 727, 794, 870, 955],
  十级职员: [627, 675, 732, 789, 846],
  技工1级: [0, 965, 1055, 1155, 1265],
  技工2级: [0, 911, 1001, 1101, 1201],
  技工3级: [780, 850, 930, 1020, 1120],
  技工4级: [725, 785, 855, 935, 1025],
  技工5级: [660, 710, 770, 830, 890],
  事业普工: [610, 660, 720, 780, 840],
  见习试用: [578, 578, 0, 0, 0]
}

/** 岗位等级 → 普通事业「岗位津贴」5 档（对应工龄 1 / 10 / 20 / 30 / 40 年）。 */
export const SHUYANG_GENERAL_POST_ALLOWANCE: Record<string, readonly [number, number, number, number, number]> = {
  专技2级: [0, 0, 1149, 1249, 1349],
  专技3级: [0, 0, 1101, 1201, 1301],
  专技4级: [0, 0, 1045, 1145, 1245],
  专技5级: [0, 914, 1004, 1104, 1204],
  专技6级: [0, 873, 963, 1063, 1163],
  专技7级: [0, 830, 920, 1020, 1120],
  专技8级: [739, 809, 889, 979, 1079],
  专技9级: [683, 753, 833, 923, 1023],
  专技10级: [637, 707, 787, 877, 977],
  专技11级: [604, 664, 734, 814, 904],
  专技12级: [591, 641, 701, 771, 851],
  专技13级: [541, 581, 621, 671, 731],
  管理3级: [0, 0, 1369, 1509, 1659],
  管理4级: [0, 0, 1230, 1360, 1510],
  管理5级: [0, 0, 1101, 1231, 1381],
  管理6级: [0, 869, 989, 1119, 1269],
  管理7级: [0, 767, 867, 977, 1087],
  管理8级: [629, 689, 759, 839, 929],
  管理9级: [591, 641, 701, 771, 851],
  管理10级: [541, 581, 621, 671, 731],
  五级职员: [0, 0, 1046, 1170, 1312],
  六级职员: [0, 826, 940, 1064, 1206],
  七级职员: [0, 729, 824, 929, 1033],
  八级职员: [598, 655, 722, 798, 883],
  九级职员: [562, 609, 666, 733, 809],
  十级职员: [514, 552, 590, 638, 695],
  技工1级: [0, 810, 880, 960, 1040],
  技工2级: [0, 768, 838, 908, 988],
  技工3级: [651, 711, 771, 841, 921],
  技工4级: [600, 660, 720, 780, 840],
  技工5级: [550, 600, 650, 700, 750],
  事业普工: [500, 550, 600, 650, 700],
  见习试用: [485, 485, 0, 0, 0]
}

/** 2021 / 2024 试用期工资集合（含普专、义教、管理/职员/工人），用于校对新进见习试用行。 */
export const OFFICIAL_PROBATION_SALARIES: Record<'2021' | '2024', readonly number[]> = {
  '2021': [1420, 1460, 1530, 1580, 1660, 1699, 1754, 1780, 1810, 1940, 1991, 2120, 2134, 2354, 2360, 2596, 2620, 2909],
  '2024': [1710, 1770, 1881, 1947, 2020, 2180, 2222, 2380, 2398, 2618, 2650, 2915, 2950, 3245]
}

/** 江苏非义务教育教师（高中/幼儿园/职教）提高 10% 取整规则：见分进元（Math.ceil(base * 1.1)）。 */
export function applyRaiseTenPercent(base: number): number {
  return Math.ceil(Math.round(base * 110) / 100)
}

const CN_NUM_MAP: Record<string, number> = {
  一: 1,
  二: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
  十: 10,
  十一: 11,
  十二: 12,
  十三: 13
}

/** 将「专技十一级 / 专技11级 / 专技11 / 技术工三级 / 普通工」标准化为官方标准表键名。 */
export function normalizeOfficialPostLevel(raw: unknown): string {
  const s = String(raw ?? '').replace(/[\s　()（）]/g, '')
  if (!s) return ''
  if (/见习|试用/.test(s)) return '见习试用'
  if (/普通工|事业普工|普工/.test(s)) return '事业普工'

  const techMatch = /(?:专业技术|专技)(1[0-3]|[1-9]|十[一二三]|[一二三四五六七八九十])级?/.exec(s)
  if (techMatch) {
    const n = CN_NUM_MAP[techMatch[1]] ?? Number(techMatch[1])
    if (n >= 1 && n <= 13) return `专技${n}级`
  }

  const mgmtMatch = /管理(10|[1-9]|十|[一二三四五六七八九])级?/.exec(s)
  if (mgmtMatch) {
    const n = CN_NUM_MAP[mgmtMatch[1]] ?? Number(mgmtMatch[1])
    if (n >= 1 && n <= 10) return `管理${n}级`
  }

  const staffMatch = /(10|[5-9]|十|[五六七八九])级职员/.exec(s)
  if (staffMatch) {
    const numToCn: Record<number, string> = { 5: '五', 6: '六', 7: '七', 8: '八', 9: '九', 10: '十' }
    const n = CN_NUM_MAP[staffMatch[1]] ?? Number(staffMatch[1])
    if (numToCn[n]) return `${numToCn[n]}级职员`
  }

  const workerMatch = /技[术]?工([1-5]|[一二三四五])级?/.exec(s)
  if (workerMatch) {
    const n = CN_NUM_MAP[workerMatch[1]] ?? Number(workerMatch[1])
    if (n >= 1 && n <= 5) return `技工${n}级`
  }

  return ''
}

/** 解析薪级文本（「13级」「13 级」「13」）为 1~65 整数。 */
export function parseOfficialGradeNumber(raw: unknown): number | null {
  const s = String(raw ?? '').replace(/^[\s　|｜]+|[\s　|｜]+$/g, '').replace(/[\s　]/g, '')
  if (!s || /^[-—–_]+$/.test(s)) return null
  const m = /^(\d{1,2})级?$/.exec(s)
  if (!m) return null
  const n = Number(m[1])
  return n >= 1 && n <= 65 ? n : null
}

/** 根据年月推断适用的国家基本工资标准版本。 */
export function inferStandardVersionByYm(ym?: string, fallbackYear?: number): SalaryStandardVersion {
  const clean = String(ym ?? '').replace(/[^\d]/g, '')
  if (clean.length >= 6) {
    const yyyymm = Number(clean.slice(0, 6))
    if (yyyymm >= 202407) return '2024'
    if (yyyymm >= 202110) return '2021'
    return '2018'
  }
  const yr = fallbackYear ?? new Date().getFullYear()
  if (yr >= 2024) return '2024'
  if (yr >= 2021) return '2021'
  return '2018'
}

/** 返回指定岗位等级在指定版本（或所有相邻版本）下的全部合法标准岗位工资金额（含普事、提10%、义教）。 */
export function getAllowedPostSalaries(
  postLevel: string,
  versions: readonly SalaryStandardVersion[] = ['2024', '2021', '2018']
): number[] {
  const norm = normalizeOfficialPostLevel(postLevel)
  if (!norm) return getExtendedAllowedPostSalaries(postLevel, versions)
  const set = new Set<number>()
  for (const ver of versions) {
    const std = OFFICIAL_BASIC_SALARY_STANDARDS[ver]
    if (norm === '见习试用') {
      if (ver === '2021' || ver === '2024') {
        for (const v of OFFICIAL_PROBATION_SALARIES[ver]) set.add(v)
      }
      continue
    }
    if (norm.startsWith('专技')) {
      const base = std.tech.posts[norm]
      if (base) {
        set.add(base)
        set.add(applyRaiseTenPercent(base))
      }
      const comp = std.compulsory.posts[norm]
      if (comp) set.add(comp)
    } else if (norm.startsWith('管理')) {
      const base = std.mgmt.posts[norm]
      if (base) {
        set.add(base)
        set.add(applyRaiseTenPercent(base))
      }
    } else if (norm.endsWith('职员')) {
      const base = std.staff.posts[norm]
      if (base) {
        set.add(base)
        set.add(applyRaiseTenPercent(base))
      }
    } else {
      const base = std.worker.posts[norm]
      if (base) {
        set.add(base)
        set.add(applyRaiseTenPercent(base))
      }
    }
  }
  if (set.size === 0) {
    for (const v of getExtendedAllowedPostSalaries(postLevel, versions)) {
      set.add(v)
    }
  }
  return Array.from(set).sort((a, b) => a - b)
}

/** 返回指定薪级在指定版本下的全部合法标准薪级工资金额（含普事、提10%、义教、工勤）。 */
export function getAllowedGradeSalaries(
  gradeNumber: number,
  options: { postLevel?: string; versions?: readonly SalaryStandardVersion[] } = {}
): number[] {
  if (!Number.isInteger(gradeNumber) || gradeNumber < 1 || gradeNumber > 65) return []
  const versions = options.versions ?? ['2024', '2021', '2018']
  const normPost = normalizeOfficialPostLevel(options.postLevel ?? '')
  const isWorker = normPost.startsWith('技工') || normPost === '事业普工'
  const set = new Set<number>()
  for (const ver of versions) {
    const std = OFFICIAL_BASIC_SALARY_STANDARDS[ver]
    if (isWorker) {
      const w = std.worker.grades[gradeNumber - 1]
      if (w) {
        set.add(w)
        set.add(applyRaiseTenPercent(w))
      }
    } else {
      const base = std.tech.grades[gradeNumber - 1]
      if (base) {
        set.add(base)
        set.add(applyRaiseTenPercent(base))
      }
      const comp = std.compulsory.grades[gradeNumber - 1]
      if (comp) set.add(comp)
      if (!normPost && gradeNumber <= std.worker.grades.length) {
        const w = std.worker.grades[gradeNumber - 1]
        if (w) set.add(w)
      }
    }
  }
  return Array.from(set).sort((a, b) => a - b)
}

/** 返回指定岗位等级在沭阳现行标准下的合法岗位津贴/义教津贴金额集合（若提供工龄则可精确匹配档位）。 */
export function getAllowedPostAllowances(postLevel: string, workingYears?: number | null): number[] {
  const norm = normalizeOfficialPostLevel(postLevel)
  if (!norm) return getExtendedAllowedPostAllowances(postLevel)
  const compRow = SHUYANG_COMPULSORY_POST_ALLOWANCE[norm]
  const genRow = SHUYANG_GENERAL_POST_ALLOWANCE[norm]
  const set = new Set<number>()
  const pickTierIdx = (years: number): number => {
    if (years >= 40) return 4
    if (years >= 30) return 3
    if (years >= 20) return 2
    if (years >= 10) return 1
    return 0
  }
  if (workingYears !== undefined && workingYears !== null && Number.isFinite(workingYears) && workingYears > 0) {
    const idx = pickTierIdx(workingYears)
    if (compRow?.[idx]) set.add(compRow[idx])
    if (genRow?.[idx]) set.add(genRow[idx])
    // 临近跨档年份允许相邻一档容错（年度口径差异 1 年）
    for (const d of [-1, 1]) {
      const adj = pickTierIdx(Math.max(1, workingYears + d))
      if (compRow?.[adj]) set.add(compRow[adj])
      if (genRow?.[adj]) set.add(genRow[adj])
    }
  }
  if (set.size === 0) {
    for (const v of compRow ?? []) if (v > 0) set.add(v)
    for (const v of genRow ?? []) if (v > 0) set.add(v)
  }
  if (set.size === 0) {
    for (const v of getExtendedAllowedPostAllowances(postLevel)) {
      set.add(v)
    }
  }
  return Array.from(set).sort((a, b) => a - b)
}

export type ArchiveRowCalibrationIssue = {
  field: string
  cellIndex: number | null
  ocrValue: string
  suggestedValues: number[]
  message: string
  kind?: 'standard_mismatch' | 'required_missing' | 'context_missing' | 'arithmetic_mismatch'
}

export type ArchiveRowCalibratedSalary = {
  postLevel: string
  beforePostLevel: string
  afterPostLevel: string
  effectiveYm: string
  workStartYm: string
  workingYears: number | null
  beforePostSalary: number | null
  beforeGradeLevel: number | null
  beforeGradeSalary: number | null
  beforePostAllowance: number | null
  beforeLivingAllowance: number | null
  beforeSubtotal: number | null
  afterPostSalary: number | null
  afterGradeLevel: number | null
  afterGradeSalary: number | null
  afterPostAllowance: number | null
  afterLivingAllowance: number | null
  afterSubtotal: number | null
  monthlyDelta: number | null
}

export type ArchiveRowCalibrationResult = {
  status: 'ok' | 'mismatch' | 'unverifiable'
  checkedRuleCount: number
  issues: ArchiveRowCalibrationIssue[]
  salary: ArchiveRowCalibratedSalary
  corrections?: StandardCorrection[]
}

function parseMoneyCell(raw: unknown): number | null {
  const s = String(raw ?? '').replace(/^[\s|｜]+|[\s|｜]+$/g, '').replace(/[\s,，￥¥元]/g, '').trim()
  if (!s || /^[-—–_]+$/.test(s)) return null
  if (!/^-?\d+(?:\.\d{1,2})?$/.test(s)) return null
  const n = Number(s)
  return Number.isFinite(n) ? n : null
}

export function normalizeYmValue(raw: unknown): string {
  const s = String(raw ?? '').trim()
  if (!s) return ''
  const m = /((?:19|20)\d{2})\s*[.\-/年]\s*(\d{1,2})/.exec(s)
  if (m) {
    const y = Number(m[1])
    const mo = Number(m[2])
    if (y >= 1950 && y <= 2099 && mo >= 1 && mo <= 12) {
      return `${y}-${String(mo).padStart(2, '0')}`
    }
  }
  const compact = /^((?:19|20)\d{2})(\d{2})$/.exec(s.replace(/\s+/g, ''))
  if (compact) {
    const y = Number(compact[1])
    const mo = Number(compact[2])
    if (mo >= 1 && mo <= 12) return `${y}-${String(mo).padStart(2, '0')}`
  }
  return ''
}

function parseWorkingYears(raw: unknown): number | null {
  const s = String(raw ?? '').trim().replace(/．/g, '.')
  const m = /^(\d{1,2}(?:\.\d{1,2})?)\s*年?$/.exec(s)
  if (!m) return null
  const n = Number(m[1])
  return Number.isFinite(n) && n >= 0 && n <= 60 ? n : null
}

function normHeading(h: string): string {
  return String(h ?? '').replace(/[\s\r\n()（）]/g, '')
}

function findHeadingIndices(headings: readonly string[], pattern: RegExp): number[] {
  const out: number[] = []
  for (let i = 0; i < headings.length; i += 1) {
    if (pattern.test(normHeading(headings[i] ?? ''))) out.push(i)
  }
  return out
}

function nearestSuggested(actual: number, allowed: readonly number[]): number[] {
  if (!allowed.length) return []
  return [...allowed].sort((a, b) => Math.abs(a - actual) - Math.abs(b - actual)).slice(0, 3)
}

/** Never infer physical position from the number of printed columns. Only the independently
 * validated semantic header may govern automatic corrections and matching. */
export function alignRowCellsToHeadings(cells:readonly string[],headings:readonly string[],_verified=false):{cells:string[];headings:string[];shifted:boolean}{
  return {cells:cells.map(c=>String(c??'').trim()),headings:headings.map(h=>String(h??'').trim()),shifted:false}
}
type StrictContext = { changeType?: string; unitName?: string; title?: string; approvalDate?: string }
type StandardCorrection = { index:number; previous:string; value:string; basis:string }
function strictSalaryChecks(cells: readonly string[], headings: readonly string[], salary: ArchiveRowCalibratedSalary,
  options: StrictContext): { issues: ArchiveRowCalibrationIssue[]; corrections: StandardCorrection[]; checkedRuleCount:number } {
  const issues: ArchiveRowCalibrationIssue[] = [], corrections: StandardCorrection[] = []
  let checkedRuleCount=0
  const hs=headings.map(normHeading)
  const idx=(re:RegExp)=>hs.findIndex(h=>re.test(h))
  const val=(i:number)=>String(cells[i]??'').trim()
  const money=(i:number)=>i<0?null:parseMoneyCell(val(i))
  const issue=(i:number,field:string,message:string, kind:ArchiveRowCalibrationIssue['kind']='standard_mismatch',suggestedValues:number[]=[])=>issues.push({field,cellIndex:i<0?null:i,ocrValue:val(i),suggestedValues,message,kind})
  const month=salary.effectiveYm
  const unit=options.unitName??''
  const school=/小学|初中|义务教育|九年一贯/.test(unit)&&!/高中|高级中学/.test(unit)?'compulsory':/高中|高级中学/.test(unit)?'general':''
  const raise=val(idx(/提高10%|提高百分之十/))
  const raised=/^(是|√|✓|10%|提高)$/.test(raise)?true:/^(否|×|不提高|0)$/.test(raise)?false:null
  const standardAdjustment=options.changeType==='salary_standard'||/调整工资标准|工资标准调整/.test(options.title??'')
  const isGradePromotion=options.changeType==='grade_promotion'||/每年一次晋级|年度晋级|正常晋级/.test(options.title??'')
  const isProbationRegular=options.changeType==='probation_regular'||/工资定级|转正定级|初次定级|新参加工作/.test(options.title??'')
  const isHistoricalPre2018=Boolean(month&&month<'2018-07')
  const version=month&&month>='2018-07'?inferStandardVersionByYm(month):null
  const prior: SalaryStandardVersion|null=version==='2024'?'2021':version==='2021'?'2018':null
  const transition=standardAdjustment&&(month==='2024-07'||month==='2021-10')
  const effNum=Number(String(month||'').replace(/[^\d]/g,'').slice(0,6))||0
  // Missing date or unresolved transition cannot be used for an automatic change.
  // For non-standard-adjustment rosters (promotion/post/regularization), allow transition-period
  // dual-version tolerance (2024.07~2025.02 -> 2024/2021; 2021.10~2022.06 -> 2021/2018).
  const versionsFor=(side:string):SalaryStandardVersion[]=>{
    if(!version)return []
    if(side==='变动前'&&standardAdjustment)return transition&&prior?[prior]:[]
    if(!standardAdjustment&&version==='2024'&&effNum>=202407&&effNum<=202502)return ['2024','2021']
    if(!standardAdjustment&&version==='2021'&&effNum>=202110&&effNum<=202206)return ['2021','2018']
    return [version]
  }
  const sharedPost=idx(/^(岗位等级|岗位|聘任岗位)$/)
  const sharedGrade=idx(/^薪级(?:等级)?$/)
  const work=idx(/工作年限|工龄/), study=idx(/应计学龄|学龄/)
  const workYears=work>=0?parseWorkingYears(val(work)):null
  const studyRaw=study>=0?val(study):''
  const studyYears=study>=0?(/^[-—–]+$/.test(studyRaw)?0:parseWorkingYears(studyRaw)):null
  const exactYears=workYears!==null&&studyYears!==null?workYears+studyYears:work<0&&isProbationRegular&&studyYears!==null?1+studyYears:null
  const rowContext=val(idx(/人员类别|人员类型/))
  const amountRole=/岗位工资|职务工资|薪级工资|级别工资|见习工资|试用工资|岗位津贴|义教津贴|生活补贴|义教补贴/
  const subtotal=(side:string)=>idx(new RegExp('^'+side+'(?:小计|工资合计)$'))
  // An equation is independent only if every printed constituent is readable, and it actually contains this cell.
  const equation=(i:number,replacement:number): boolean|null=>{
    const side=hs[i]?.startsWith('变动前')?'变动前':hs[i]?.startsWith('变动后')?'变动后':''
    if(!side)return null
    const total=subtotal(side),parts=hs.map((h,j)=>h.startsWith(side)&&amountRole.test(h)?j:-1).filter(j=>j>=0)
    if(total<0||!parts.includes(i)||parts.length<2||money(total)===null||hs.some(h=>/^列\d+$/.test(h)))return null
    let sum=0
    for(const j of parts){let m=j===i?replacement:money(j);if(m===null){if(/^[-—–]+$/.test(val(j)))m=0;else return null}sum+=Math.round(m*100)}
    return sum===Math.round(money(total)!*100)
  }
  for(const side of ['变动前','变动后']){
    const sideCorrections: StandardCorrection[] = []
    const vs=versionsFor(side)
    const pl=idx(new RegExp('^'+side+'(?:岗位等级|岗位|聘任岗位)$')), gl=idx(new RegExp('^'+side+'薪级(?:等级)?$'))
    const pi=pl>=0?pl:sharedPost, gi=gl>=0?gl:sharedGrade
    const pa=idx(new RegExp('^'+side+'(?:岗位工资|职务工资)$')), ga=idx(new RegExp('^'+side+'(?:薪级工资|级别工资)$'))
    const probation=idx(new RegExp('^'+side+'(?:见习工资|试用工资)$'))
    if(probation>=0&&(money(probation)??0)>0&&[pa,ga].every(j=>j<0||money(j)===0||/^[-—–]*$/.test(val(j))))continue
    const post=normalizeOfficialPostLevel(val(pi))
    const grade=parseOfficialGradeNumber(val(gi))
    // 见习/试用期工资直接印在岗位工资列且无薪级工资时（如新进定级表变动前），不套用正式岗级标准表，防止误判为技工等其他系列
    if((post==='见习试用'||/见习|试用/.test(val(pi)))&&(ga<0||money(ga)===null||money(ga)===0||/^[-—–！!]*$/.test(val(ga))))continue
    // 23 列精简版新进定级表无岗位等级列：变动前薪级/薪级工资为空或横杠杂点，且其余金额之和精确等于变动前小计时，视为见习期空薪级
    if(side==='变动前'&&isProbationRegular&&pi<0){
      const isBlankOrNoise=(s:string)=>!s||/^[-—–_－=~·•.,，、'’`"!！|｜:：;；]+$/.test(s)
      if((gi<0||isBlankOrNoise(val(gi)))&&(ga<0||isBlankOrNoise(val(ga)))){
        const totalIdx=subtotal('变动前'),totalVal=money(totalIdx)
        if(totalVal!==null){
          const parts=hs.map((h,j)=>h.startsWith('变动前')&&amountRole.test(h)&&j!==ga?j:-1).filter(j=>j>=0)
          const partVals=parts.map(j=>money(j))
          if(parts.length>=2&&partVals.every(v=>v!==null)&&partVals.reduce((acc,v)=>acc!+Math.round(v!*100),0)===Math.round(totalVal*100))continue
        }
      }
    }
    const available=(fixedPost:string)=>{
      if(!vs.length)return []
      const tracks:SalaryTrackKey[]=['tech','compulsory','mgmt','staff','worker']
      return vs.flatMap(ver=>{
        const std=OFFICIAL_BASIC_SALARY_STANDARDS[ver]
        return tracks.flatMap(track=>{
          if(track==='compulsory'&&(school==='general'||raised===false))return []
          if(track==='tech'&&school==='compulsory')return []
          if(/工勤|工人/.test(rowContext)&&track!=='worker')return []
          if(/管理/.test(rowContext)&&track!=='mgmt'&&track!=='staff')return []
          if(/专技|专业技术/.test(rowContext)&&track!=='tech'&&track!=='compulsory')return []
          if(fixedPost&&!std[track].posts[fixedPost])return []
          const raises=track==='compulsory'?[false]:raised===null?[false,true]:[raised]
          return raises.map(r=>({ver, track, standard:std[track], amount:(n:number)=>r?applyRaiseTenPercent(n):n}))
        })
      })
    }
    const pair=(li:number,mi:number,isGrade:boolean)=>{
      if(mi<0)return // unprinted optional column is not a missing value
      if(isHistoricalPre2018)return // 2018-07 之前的老档案不套用 2018+ 标准表，保留算式核验
      if(li<0){issue(mi,hs[mi],'工资列已打印，但等级列无法定位；不能反推修正','context_missing');return}
      if(!vs.length){issue(mi,hs[mi],'实际起薪年月或调标前后版本不能唯一确定','context_missing');return}
      const pairs=new Map<string,{level:string;amount:number}>()
      let contexts=available(isGrade?post:'')
      // An independently consistent second pair may narrow the context. Conflicting pair
      // data never narrows the candidate set merely because it is numerically closer.
      const corroborated=contexts.filter(c=>isGrade?Boolean(post&&money(pa)!==null&&c.standard.posts[post]&&c.amount(c.standard.posts[post])===money(pa)):
        grade!==null&&money(ga)!==null&&Boolean(c.standard.grades[grade-1])&&c.amount(c.standard.grades[grade-1])===money(ga))
      if(corroborated.length)contexts=corroborated
      const activeVers=[...new Set(contexts.map(c=>c.ver))]
      const verLabel=activeVers.join('/')
      for(const c of contexts){
        const rows=isGrade?c.standard.grades.map((n,k)=>[String(k+1),n] as const):Object.entries(c.standard.posts)
        for(const [level,n] of rows){
          if(isGrade&&post){const range=c.standard.gradeRanges[post]?.split('-').map(Number);if(range?.length===2&&(Number(level)<range[0]||Number(level)>range[1]))continue}

          const amount=c.amount(n);pairs.set(level+'|'+amount,{level,amount})
        }
      }
      const observedLevel=isGrade?(grade===null?'':String(grade)):post
      const observedAmount=money(mi)
      const forward=[...pairs.values()].filter(p=>p.level===observedLevel), reverse=[...pairs.values()].filter(p=>p.amount===observedAmount)
      if(forward.some(p=>p.amount===observedAmount)){checkedRuleCount++;return}
      const candidates=new Map<string,StandardCorrection>()
      const add=(index:number,value:string,basis:string)=>candidates.set(index+'|'+value,{index,previous:val(index),value,basis})
      const levelRecognized=forward.length>0,amountRecognized=reverse.length>0
      const forwardAmounts=[...new Set(forward.map(p=>p.amount))]
      const reverseLevels=[...new Set(reverse.map(p=>p.level))]
      const ownLevel=li===pl||li===gl // shared levels cannot be corrected from one side
      if(levelRecognized&&forwardAmounts.length===1&&(!amountRecognized||equation(mi,forwardAmounts[0])===true)&&equation(mi,forwardAmounts[0])!==false){
        add(mi,String(forwardAmounts[0]),`${verLabel}适用标准：等级唯一对应金额`)
      }
      const postSeries=(lvl:string)=>/^专技/.test(lvl)?'tech':/^管理/.test(lvl)?'mgmt':/^技工|普工/.test(lvl)?'worker':/职员/.test(lvl)?'staff':/见习|试用/.test(lvl)?'probation':''
      const sameSeries=isGrade||!observedLevel||!postSeries(observedLevel)||postSeries(observedLevel)===postSeries(reverseLevels[0]??'')
      if(amountRecognized&&ownLevel&&reverseLevels.length===1&&sameSeries&&(!levelRecognized||equation(mi,observedAmount!)===true)&&equation(mi,observedAmount!)!==false){
        add(li,isGrade?reverseLevels[0]+'级':reverseLevels[0],`${verLabel}适用标准：金额唯一对应等级`)
      }
      checkedRuleCount++
      if(candidates.size===1)sideCorrections.push([...candidates.values()][0])
      issue(mi,hs[mi],`等级与金额不一致；合法金额：${forwardAmounts.join('/')||'无法确定'}；合法等级：${reverseLevels.join('/')||'无法确定'}`, !val(mi)||!val(li)?'required_missing':'standard_mismatch',forwardAmounts)
    }
    pair(pi,pa,false);pair(gi,ga,true)
    for(const [re,kind] of [[new RegExp('^'+side+'(?:岗位津贴|义教津贴)$'),'post'],[new RegExp('^'+side+'(?:生活补贴|义教补贴)$'),'living']] as const){
      const i=idx(re);if(i<0)continue
      if(!month||month<'2022-01')continue
      const observed=money(i)
      const rawText=val(i)
      const allowanceSchool=/义教津贴|义教补贴/.test(hs[i])?'compulsory':/岗位津贴|生活补贴/.test(hs[i])?'general':school
      const resolveAllowed=():number[]=>{
        if(!allowanceSchool||(kind==='post'&&(exactYears===null||!post)))return []
        const tierOf=(y:number)=>y>=40?4:y>=30?3:y>=20?2:y>=10?1:0
        const postTable=allowanceSchool==='compulsory'?SHUYANG_COMPULSORY_POST_ALLOWANCE:SHUYANG_GENERAL_POST_ALLOWANCE
        const livingStd=allowanceSchool==='compulsory'?SHUYANG_COMPULSORY_LIVING_ALLOWANCE:SHUYANG_GENERAL_LIVING_ALLOWANCE
        const approvalYear=options.approvalDate&&/^\d{4}-/.test(options.approvalDate)?Number(options.approvalDate.slice(0,4)):0
        const effYear=month&&/^\d{4}-/.test(month)?Number(month.slice(0,4)):0
        const crossYearDelta=side==='变动后'&&approvalYear>=1990&&effYear>approvalYear&&effYear-approvalYear<=2?effYear-approvalYear:0
        const candidateYears=exactYears===null?[]:side==='变动前'&&isGradePromotion&&exactYears>1?[...new Set([exactYears-1,exactYears])]:crossYearDelta>0?[...new Set([exactYears,exactYears+crossYearDelta])]:[exactYears]
        return kind==='living'?[livingStd]:[...new Set(candidateYears.map(y=>postTable[post]?.[tierOf(y)]).filter((v):v is number=>v!==undefined&&v>0))]
      }
      if(observed===null){
        const allowedList=rawText?resolveAllowed():[]
        if(allowedList.length===1&&equation(i,allowedList[0])===true){
          checkedRuleCount++
          issue(i,hs[i],`标准 ${allowedList[0]}，识别 ${rawText}`,'standard_mismatch',allowedList)
          sideCorrections.push({index:i,previous:rawText,value:String(allowedList[0]),basis:'明确学校类型及工龄+应计学龄档位，独立小计核验'})
          continue
        }
        issue(i,hs[i],'已打印津补贴值缺失','required_missing');continue
      }
      if(!allowanceSchool||kind==='post'&&(exactYears===null||!post)){issue(i,hs[i],'学校类型、工龄和应计学龄须可靠确认，不能猜测档位','context_missing');continue}
      const allowedList=resolveAllowed()
      if(!allowedList.length)continue
      checkedRuleCount++
      if(!allowedList.includes(observed)){issue(i,hs[i],`标准 ${allowedList.join('/')}，识别 ${observed}`,'standard_mismatch',allowedList);if(allowedList.length===1&&equation(i,allowedList[0])===true)sideCorrections.push({index:i,previous:val(i),value:String(allowedList[0]),basis:'明确学校类型及工龄+应计学龄档位，独立小计核验'})}
    }
    // Multiple simultaneous changes on the SAME side could depend on each other;
    // independent single corrections on 变动前 and 变动后 are evaluated separately.
    if(sideCorrections.length===1)corrections.push(sideCorrections[0])
  }
  return {issues,corrections,checkedRuleCount}
}


export function calibrateArchiveSalaryRow(
  cells: readonly string[],
  headings: readonly string[],
  options: { archiveYear?: number; templateVerified?: boolean } & StrictContext = {}
): ArchiveRowCalibrationResult {
  const aligned = alignRowCellsToHeadings(cells, headings, options.templateVerified)
  const safeHeadings = aligned.headings
  const safeCells = aligned.cells

  const postLevelIdxs = findHeadingIndices(safeHeadings, /岗位等级|变动[前后].*岗位等级|聘任岗位|^(?:变动[前后])?岗位$/)
  const postSalaryIdxs = findHeadingIndices(safeHeadings, /岗位工资|职务工资/)
  const gradeLevelIdxs = findHeadingIndices(safeHeadings, /^(?:变动[前后])?薪级$|^薪级等级$/)
  const gradeSalaryIdxs = findHeadingIndices(safeHeadings, /薪级工资|级别工资/)
  const postAllowIdxs = findHeadingIndices(safeHeadings, /岗位津贴|义教津贴/)
  const livingAllowIdxs = findHeadingIndices(safeHeadings, /生活补贴|义教补贴/)
  const subtotalIdxs = findHeadingIndices(safeHeadings, /小计|工资合计/)
  const deltaIdx = findHeadingIndices(safeHeadings, /月增资|增资额/)[0] ?? -1
  const effIdxs = findHeadingIndices(safeHeadings, /起薪年月|起薪时间|执行时间|执行年月/)
  const workStartIdx = findHeadingIndices(safeHeadings, /工作时间|参加工作/)[0] ?? -1
  const workYearsIdx = findHeadingIndices(safeHeadings, /工作年限|工龄/)[0] ?? -1
  const schoolYearsIdx = findHeadingIndices(safeHeadings, /应计学龄|学龄/)[0] ?? -1

  // 区分变动前/变动后列索引
  const splitBeforeAfter = (idxs: number[], beforeRe: RegExp, afterRe: RegExp): [number, number] => {
    const explicitBefore = idxs.find((i) => beforeRe.test(normHeading(safeHeadings[i])))
    const explicitAfter = idxs.find((i) => afterRe.test(normHeading(safeHeadings[i])))
    if (explicitBefore !== undefined || explicitAfter !== undefined) {
      return [explicitBefore ?? -1, explicitAfter ?? -1]
    }
    if (idxs.length >= 2) return [idxs[0], idxs[idxs.length - 1]]
    if (idxs.length === 1) return [-1, idxs[0]]
    return [-1, -1]
  }

  const [beforePostLevelIdx, afterPostLevelIdx] = splitBeforeAfter(postLevelIdxs, /变动前|原/, /变动后|新/)
  const [beforePostSalIdx, afterPostSalIdx] = splitBeforeAfter(postSalaryIdxs, /变动前|原/, /变动后|新/)
  const [beforeGradeLvlIdx, afterGradeLvlIdx] = splitBeforeAfter(gradeLevelIdxs, /变动前|原/, /变动后|新/)
  const [beforeGradeSalIdx, afterGradeSalIdx] = splitBeforeAfter(gradeSalaryIdxs, /变动前|原/, /变动后|新/)
  const [beforePostAllowIdx, afterPostAllowIdx] = splitBeforeAfter(postAllowIdxs, /变动前|原/, /变动后|新/)
  const [beforeLivingIdx, afterLivingIdx] = splitBeforeAfter(livingAllowIdxs, /变动前|原/, /变动后|新/)
  const [beforeSubtotalIdx, afterSubtotalIdx] = splitBeforeAfter(subtotalIdxs, /变动前|原/, /变动后|新/)

  const sharedPostLevel =
    postLevelIdxs.length === 1 ? normalizeOfficialPostLevel(safeCells[postLevelIdxs[0]]) : ''
  const beforePostLevel =
    (beforePostLevelIdx >= 0 ? normalizeOfficialPostLevel(safeCells[beforePostLevelIdx]) : '') || sharedPostLevel
  const afterPostLevel =
    (afterPostLevelIdx >= 0 ? normalizeOfficialPostLevel(safeCells[afterPostLevelIdx]) : '') || sharedPostLevel

  // 起薪年月优先取靠后的「起薪年月」列，否则取首个有效年月
  let effectiveYm = ''
  for (let i = effIdxs.length - 1; i >= 0; i -= 1) {
    const ym = normalizeYmValue(safeCells[effIdxs[i]])
    if (ym) {
      effectiveYm = ym
      break
    }
  }
  const workStartYm = workStartIdx >= 0 ? normalizeYmValue(safeCells[workStartIdx]) : ''
  const workingYears = workYearsIdx >= 0 ? parseWorkingYears(safeCells[workYearsIdx]) : null
  const schoolYears = schoolYearsIdx >= 0 ? parseWorkingYears(safeCells[schoolYearsIdx]) : null
  // 江苏/沭阳岗位津贴按「套改年限 = 工作年限 + 应计学龄」分档；若表内无应计学龄列，按常见学龄（0~5年）并集容错
  const effectiveAllowanceYearsList: number[] = []
  if (workingYears !== null) {
    effectiveAllowanceYearsList.push(workingYears)
    if (schoolYears !== null && schoolYears > 0) {
      effectiveAllowanceYearsList.push(workingYears + schoolYears)
    } else if (schoolYearsIdx < 0) {
      effectiveAllowanceYearsList.push(workingYears + 3, workingYears + 4, workingYears + 5)
    }
  }

  const salary: ArchiveRowCalibratedSalary = {
    postLevel: afterPostLevel || beforePostLevel,
    beforePostLevel,
    afterPostLevel,
    effectiveYm,
    workStartYm,
    workingYears,
    beforePostSalary: beforePostSalIdx >= 0 ? parseMoneyCell(safeCells[beforePostSalIdx]) : null,
    beforeGradeLevel: beforeGradeLvlIdx >= 0 ? parseOfficialGradeNumber(safeCells[beforeGradeLvlIdx]) : null,
    beforeGradeSalary: beforeGradeSalIdx >= 0 ? parseMoneyCell(safeCells[beforeGradeSalIdx]) : null,
    beforePostAllowance: beforePostAllowIdx >= 0 ? parseMoneyCell(safeCells[beforePostAllowIdx]) : null,
    beforeLivingAllowance: beforeLivingIdx >= 0 ? parseMoneyCell(safeCells[beforeLivingIdx]) : null,
    beforeSubtotal: beforeSubtotalIdx >= 0 ? parseMoneyCell(safeCells[beforeSubtotalIdx]) : null,
    afterPostSalary: afterPostSalIdx >= 0 ? parseMoneyCell(safeCells[afterPostSalIdx]) : null,
    afterGradeLevel: afterGradeLvlIdx >= 0 ? parseOfficialGradeNumber(safeCells[afterGradeLvlIdx]) : null,
    afterGradeSalary: afterGradeSalIdx >= 0 ? parseMoneyCell(safeCells[afterGradeSalIdx]) : null,
    afterPostAllowance: afterPostAllowIdx >= 0 ? parseMoneyCell(safeCells[afterPostAllowIdx]) : null,
    afterLivingAllowance: afterLivingIdx >= 0 ? parseMoneyCell(safeCells[afterLivingIdx]) : null,
    afterSubtotal: afterSubtotalIdx >= 0 ? parseMoneyCell(safeCells[afterSubtotalIdx]) : null,
    monthlyDelta: deltaIdx >= 0 ? parseMoneyCell(safeCells[deltaIdx]) : null
  }

  const issues: ArchiveRowCalibrationIssue[] = []
  let checkedRuleCount = 0

  const afterVer = inferStandardVersionByYm(effectiveYm, options.archiveYear)
  const beforeVers: SalaryStandardVersion[] =
    afterVer === '2024' ? ['2021', '2024'] : afterVer === '2021' ? ['2018', '2021'] : ['2018']
  // 国家调标文件通常滞后下发并追溯执行（如 2024.07 调标于 2025.01 下发），
  // 因此过渡期内（2024.07~2025.02 / 2021.10~2022.06）先审批的职称/晋级花名册可能沿用上一版标准。
  const effNum = Number(String(effectiveYm || '').replace(/[^\d]/g, '').slice(0, 6)) || 0
  const afterVers: SalaryStandardVersion[] =
    afterVer === '2024' && effNum >= 202407 && effNum <= 202502
      ? ['2024', '2021']
      : afterVer === '2021' && effNum >= 202110 && effNum <= 202206
        ? ['2021', '2018']
        : [afterVer]

  if(options.templateVerified===false||safeCells.length!==safeHeadings.length){
    return {status:'unverifiable',checkedRuleCount:0,salary,issues:[{field:'版式',cellIndex:null,ocrValue:'',suggestedValues:[],kind:'context_missing',message:'表头或单元格对应关系尚未验证，不按物理列数推测'}],corrections:[]}
  }
  if(options.templateVerified===true){
    const result=strictSalaryChecks(safeCells,safeHeadings,salary,options)
    const arithmetic=checkArchiveArithmetic(safeCells,safeHeadings)
    result.checkedRuleCount+=arithmetic.checks
    if(arithmetic.conflict){
      const index=arithmetic.correction?.index??safeHeadings.findIndex(h=>/小计|月增资|补发金额/.test(h))
      result.issues.push({field:index>=0?safeHeadings[index]:'工资算式',cellIndex:index>=0?index:null,ocrValue:safeCells[index]??'',suggestedValues:arithmetic.correction?[Number(arithmetic.correction.value)]:[],kind:'arithmetic_mismatch',message:'工资小计、月增资或补发算式不一致，请核对原件'})
    }
    return {status:result.issues.length?'mismatch':result.checkedRuleCount?'ok':'unverifiable',salary,...result}
  }

  // 1. 变动前岗位等级 ↔ 变动前岗位工资
  if (salary.beforePostLevel && salary.beforePostSalary !== null && salary.beforePostSalary > 0) {
    const allowed = getAllowedPostSalaries(salary.beforePostLevel, beforeVers)
    if (allowed.length > 0) {
      checkedRuleCount += 1
      if (!allowed.includes(Math.round(salary.beforePostSalary))) {
        const sug = nearestSuggested(salary.beforePostSalary, allowed)
        issues.push({
          field: '变动前岗位工资',
          cellIndex: beforePostSalIdx >= 0 ? beforePostSalIdx : null,
          ocrValue: String(salary.beforePostSalary),
          suggestedValues: sug,
          message: `变动前${salary.beforePostLevel}标准应为 ${sug.join('/')}，OCR 识别为 ${salary.beforePostSalary}`
        })
      }
    }
  }

  // 2. 变动后岗位等级 ↔ 变动后岗位工资
  if (salary.afterPostLevel && salary.afterPostSalary !== null && salary.afterPostSalary > 0) {
    const allowed = getAllowedPostSalaries(salary.afterPostLevel, afterVers)
    if (allowed.length > 0) {
      checkedRuleCount += 1
      if (!allowed.includes(Math.round(salary.afterPostSalary))) {
        const sug = nearestSuggested(salary.afterPostSalary, allowed)
        issues.push({
          field: '变动后岗位工资',
          cellIndex: afterPostSalIdx >= 0 ? afterPostSalIdx : null,
          ocrValue: String(salary.afterPostSalary),
          suggestedValues: sug,
          message: `变动后${salary.afterPostLevel}标准应为 ${sug.join('/')}，OCR 识别为 ${salary.afterPostSalary}`
        })
      }
    }
  }

  // 3. 变动前薪级 ↔ 变动前薪级工资
  if (salary.beforeGradeLevel !== null && salary.beforeGradeSalary !== null && salary.beforeGradeSalary > 0) {
    const allowed = getAllowedGradeSalaries(salary.beforeGradeLevel, {
      postLevel: salary.beforePostLevel,
      versions: beforeVers
    })
    if (allowed.length > 0) {
      checkedRuleCount += 1
      if (!allowed.includes(Math.round(salary.beforeGradeSalary))) {
        const sug = nearestSuggested(salary.beforeGradeSalary, allowed)
        issues.push({
          field: '变动前薪级工资',
          cellIndex: beforeGradeSalIdx >= 0 ? beforeGradeSalIdx : null,
          ocrValue: String(salary.beforeGradeSalary),
          suggestedValues: sug,
          message: `变动前${salary.beforeGradeLevel}级薪级标准应为 ${sug.join('/')}，OCR 识别为 ${salary.beforeGradeSalary}`
        })
      }
    }
  }

  // 4. 变动后薪级 ↔ 变动后薪级工资
  if (salary.afterGradeLevel !== null && salary.afterGradeSalary !== null && salary.afterGradeSalary > 0) {
    const allowed = getAllowedGradeSalaries(salary.afterGradeLevel, {
      postLevel: salary.afterPostLevel,
      versions: afterVers
    })
    if (allowed.length > 0) {
      checkedRuleCount += 1
      if (!allowed.includes(Math.round(salary.afterGradeSalary))) {
        const sug = nearestSuggested(salary.afterGradeSalary, allowed)
        issues.push({
          field: '变动后薪级工资',
          cellIndex: afterGradeSalIdx >= 0 ? afterGradeSalIdx : null,
          ocrValue: String(salary.afterGradeSalary),
          suggestedValues: sug,
          message: `变动后${salary.afterGradeLevel}级薪级标准应为 ${sug.join('/')}，OCR 识别为 ${salary.afterGradeSalary}`
        })
      }
    }
  }

  // 5. 岗位津贴 / 义教津贴与生活补贴 / 义教补贴校验（表内存在该列时）
  const checkAllowance = (
    label: string,
    postLevel: string,
    allowVal: number | null,
    allowIdx: number,
    livingVal: number | null,
    livingIdx: number
  ) => {
    if (postLevel && allowVal !== null && allowVal > 0) {
      const allowedSet = new Set<number>()
      if (effectiveAllowanceYearsList.length > 0) {
        for (const yrs of effectiveAllowanceYearsList) {
          for (const v of getAllowedPostAllowances(postLevel, yrs)) allowedSet.add(v)
        }
      } else {
        for (const v of getAllowedPostAllowances(postLevel, null)) allowedSet.add(v)
      }
      const allowed = Array.from(allowedSet).sort((a, b) => a - b)
      if (allowed.length > 0) {
        checkedRuleCount += 1
        if (!allowed.includes(Math.round(allowVal))) {
          const sug = nearestSuggested(allowVal, allowed)
          issues.push({
            field: `${label}岗位津贴`,
            cellIndex: allowIdx >= 0 ? allowIdx : null,
            ocrValue: String(allowVal),
            suggestedValues: sug,
            message: `${label}${postLevel}岗位津贴标准档位为 ${sug.join('/')}，OCR 识别为 ${allowVal}`
          })
        }
      }
    }
    if (livingVal !== null && livingVal > 0) {
      checkedRuleCount += 1
      const validLiving = [SHUYANG_COMPULSORY_LIVING_ALLOWANCE, SHUYANG_GENERAL_LIVING_ALLOWANCE]
      if (!validLiving.includes(Math.round(livingVal))) {
        issues.push({
          field: `${label}生活补贴`,
          cellIndex: livingIdx >= 0 ? livingIdx : null,
          ocrValue: String(livingVal),
          suggestedValues: validLiving,
          message: `${label}生活补贴标准应为 ${validLiving.join('/')}，OCR 识别为 ${livingVal}`
        })
      }
    }
  }
  checkAllowance('变动前', salary.beforePostLevel, salary.beforePostAllowance, beforePostAllowIdx, salary.beforeLivingAllowance, beforeLivingIdx)
  checkAllowance('变动后', salary.afterPostLevel, salary.afterPostAllowance, afterPostAllowIdx, salary.afterLivingAllowance, afterLivingIdx)

  // 6. 行内算式钩稽校验（小计与月增资）
  const checkSubtotal = (
    label: string,
    sub: number | null,
    subIdx: number,
    parts: Array<number | null>
  ) => {
    if (sub === null) return
    const present = parts.filter((v): v is number => v !== null)
    if (present.length < 2) return
    const expected = Math.round(present.reduce((acc, v) => acc + v, 0) * 100) / 100
    checkedRuleCount += 1
    if (Math.abs(expected - sub) > 1.01) {
      issues.push({
        field: `${label}小计`,
        cellIndex: subIdx >= 0 ? subIdx : null,
        ocrValue: String(sub),
        suggestedValues: [expected],
        message: `${label}各项之和为 ${expected}，与小计 ${sub} 不一致`
      })
    }
  }
  checkSubtotal('变动前', salary.beforeSubtotal, beforeSubtotalIdx, [
    salary.beforePostSalary,
    salary.beforeGradeSalary,
    salary.beforePostAllowance,
    salary.beforeLivingAllowance
  ])
  checkSubtotal('变动后', salary.afterSubtotal, afterSubtotalIdx, [
    salary.afterPostSalary,
    salary.afterGradeSalary,
    salary.afterPostAllowance,
    salary.afterLivingAllowance
  ])

  if (salary.beforeSubtotal !== null && salary.afterSubtotal !== null && salary.monthlyDelta !== null) {
    const expectedDelta = Math.round((salary.afterSubtotal - salary.beforeSubtotal) * 100) / 100
    checkedRuleCount += 1
    if (Math.abs(expectedDelta - salary.monthlyDelta) > 1.01) {
      issues.push({
        field: '月增资额',
        cellIndex: deltaIdx >= 0 ? deltaIdx : null,
        ocrValue: String(salary.monthlyDelta),
        suggestedValues: [expectedDelta],
        message: `变动后(${salary.afterSubtotal}) - 变动前(${salary.beforeSubtotal}) = ${expectedDelta}，与月增资 ${salary.monthlyDelta} 不一致`
      })
    }
  }

  return {
    status: checkedRuleCount === 0 ? 'unverifiable' : issues.length === 0 ? 'ok' : 'mismatch',
    checkedRuleCount,
    issues,
    salary
  }
}
