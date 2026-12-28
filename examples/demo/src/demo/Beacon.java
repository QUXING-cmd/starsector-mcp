package demo;

/** 自建导航示例，不要求游戏依赖。 */
public interface Beacon {
    /** 查询本地信号。 */
    double sample();
    /** 查询给定频率的信号。 */
    double sample(float frequency);
}
